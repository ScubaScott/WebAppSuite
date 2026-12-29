// Domino live camera version identifier
const DOMINO_LIVE_VERSION = '1.3';

// Live camera for the scanner: shows the camera, outlines the tiles it finds a few times a second, and takes the picture
// either when the shutter is pressed or by itself once the camera and the tiles have held still for about a second.
// Detection misses a tile in some frames, so tiles are tracked from frame to frame: a tile seen twice stays outlined
// while the camera stays on it, and the tracked tiles are handed back with the picture.
// The picture is cut from a full-size video frame and handed back as a canvas; the page then runs it through the same
// detection and review as an uploaded photo. Depends on DominoTiles (tiles.js).
const DominoLive = (() => {

    const DETECT_DIM = 800;            // frames are analysed at this size (long side): the size the detector itself works at,
                                       // so a portrait phone frame keeps enough width to see the thin divider bars
    const DETECT_EVERY_MS = 200;       // pause between one detection finishing and the next starting
    const STEADY_TICKS = 5;            // consecutive steady detections needed before the picture is taken by itself
    const DIFF_LIMIT = 5;              // mean brightness change between two frames (0-255) that still counts as held still
    const CONFIRM_HITS = 2;            // detections of a tile before it is outlined and counted
    const KEEP_STILL = 12;             // missed detections a tile survives while the camera holds still
    const KEEP_MOVING = 2;             // missed detections a tile survives once the camera moves
    const MATCH_REACH = 0.6;           // a detection within this fraction of a tile's short side is the same tile
    const FULL_MAX_DIM = 3000;         // the captured picture is at most this large on its long side
    const GRID = 32;                   // frames are compared on a GRID x GRID sample of brightness

    // Creates a live camera.
    // options: { video, overlay, status, getTileColor(), isAuto(), onCapture(canvas, tiles), onProgress?(state) }
    function create(options) {
        const { video, overlay } = options;
        const small = document.createElement('canvas');
        const smallCtx = small.getContext('2d', { willReadFrequently: true });
        let stream = null;
        let running = false;
        let timer = null;
        let previousGrid = null;
        let tracks = [];               // { tile, hits, misses } in analysed-frame coordinates
        let steadyTicks = 0;
        let cooldownUntil = 0;
        let session = 0;               // counts stops, so a camera that opens after being cancelled is released

        function setStatus(text, state) {
            options.status.textContent = text;
            options.status.dataset.state = state || '';
        }

        // Explains why the camera could not be opened, in words a player can act on
        function describeError(err) {
            if (!window.isSecureContext) return 'The camera needs a secure (https) page. Choose a photo instead.';
            if (err && err.name === 'NotAllowedError') return 'Camera permission was denied. Allow it in the browser, or choose a photo instead.';
            if (err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError')) return 'No camera was found. Choose a photo instead.';
            return 'The camera could not be started. Choose a photo instead.';
        }

        // Opens the camera and starts the detection loop. Rejects with an Error whose message is ready to show.
        async function start() {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error(describeError(null));
            const mine = session;
            try {
                const opened = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
                    audio: false
                });
                // Cancelled while the camera was opening: give it straight back
                if (mine !== session) { opened.getTracks().forEach(track => track.stop()); return; }
                stream = opened;
                video.muted = true;
                video.srcObject = stream;
                await video.play();
            } catch (err) {
                if (mine !== session) return;
                stop();
                throw new Error(describeError(err));
            }
            if (mine !== session) return;
            running = true;
            previousGrid = null;
            tracks = [];
            steadyTicks = 0;
            cooldownUntil = Date.now() + 800;
            setStatus('Looking for tiles...', 'searching');
            timer = setTimeout(tick, DETECT_EVERY_MS);
        }

        // Turns the camera off and stops the loop
        function stop() {
            session++;
            running = false;
            clearTimeout(timer);
            if (stream) stream.getTracks().forEach(track => track.stop());
            stream = null;
            video.srcObject = null;
            const ctx = overlay.getContext('2d');
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, overlay.width, overlay.height);
        }

        // Brightness of the frame on a coarse grid
        function sample(img) {
            const grid = new Float32Array(GRID * GRID);
            for (let gy = 0; gy < GRID; gy++) {
                for (let gx = 0; gx < GRID; gx++) {
                    const x = Math.floor((gx + 0.5) * img.width / GRID), y = Math.floor((gy + 0.5) * img.height / GRID);
                    const p = (y * img.width + x) * 4;
                    grid[gy * GRID + gx] = (img.data[p] + img.data[p + 1] + img.data[p + 2]) / 3;
                }
            }
            return grid;
        }

        // Mean brightness change since the previous detection (255 on the first frame)
        function changeFrom(grid) {
            if (!previousGrid) return 255;
            let change = 0;
            for (let i = 0; i < grid.length; i++) change += Math.abs(grid[i] - previousGrid[i]);
            return change / grid.length;
        }

        // Matches this frame's tiles to the tracked ones and drops tracks missed too often. Returns true when a tile
        // became confirmed or a confirmed tile was dropped.
        function track(found, still) {
            let changed = false;
            const free = new Set(tracks);
            const added = [];
            found.forEach(tile => {
                const c = tile.corners;
                const short = Math.min(Math.hypot(c.tr.x - c.tl.x, c.tr.y - c.tl.y), Math.hypot(c.bl.x - c.tl.x, c.bl.y - c.tl.y));
                let best = null, bestDistance = MATCH_REACH * short;
                free.forEach(t => {
                    const d = Math.hypot(t.tile.center.x - tile.center.x, t.tile.center.y - tile.center.y);
                    if (d <= bestDistance) { best = t; bestDistance = d; }
                });
                if (!best) { added.push({ tile, hits: 1, misses: 0 }); return; }
                free.delete(best);
                best.tile = tile;
                best.misses = 0;
                if (++best.hits === CONFIRM_HITS) changed = true;
            });
            free.forEach(t => { t.misses++; });
            tracks = tracks.filter(t => {
                // An unconfirmed tile has to be seen again right away
                const keep = t.hits < CONFIRM_HITS ? 1 : (still ? KEEP_STILL : KEEP_MOVING);
                if (t.misses <= keep) return true;
                if (t.hits >= CONFIRM_HITS) changed = true;
                return false;
            }).concat(added);
            return changed;
        }

        const confirmed = () => tracks.filter(t => t.hits >= CONFIRM_HITS).map(t => t.tile);

        // Draws the tile outlines over the video; (frameW, frameH) is the size of the analysed frame.
        // The video element letterboxes the picture (object-fit: contain), so on a phone held upright the picture is
        // narrower than the element and centered in it. Outlines are drawn in picture coordinates through a transform
        // that places the picture exactly where the video draws it, not stretched over the whole element.
        function draw(result, frameW, frameH) {
            const dpr = window.devicePixelRatio || 1;
            const boxW = video.clientWidth, boxH = video.clientHeight;
            const w = Math.round(boxW * dpr), h = Math.round(boxH * dpr);
            if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; }
            const ctx = overlay.getContext('2d');
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, w, h);
            const scale = Math.min(boxW / frameW, boxH / frameH);                 // picture pixels to screen pixels
            const offsetX = (boxW - frameW * scale) / 2, offsetY = (boxH - frameH * scale) / 2;
            ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY);
            ctx.lineWidth = 3 / scale;                                             // a 3 px line on screen
            result.tiles.forEach(t => {
                const c = t.corners;
                ctx.beginPath();
                [c.tl, c.tr, c.br, c.bl].forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
                ctx.closePath();
                ctx.fillStyle = 'rgba(240,180,41,0.16)';
                ctx.fill();
                ctx.strokeStyle = t.split ? '#4da3ff' : '#f0b429';
                ctx.stroke();
            });
            result.uncertain.forEach(u => {
                ctx.setLineDash([ctx.lineWidth * 3, ctx.lineWidth * 2]);
                ctx.strokeStyle = '#ff6b6b';
                ctx.strokeRect(u.box.x, u.box.y, u.box.w, u.box.h);
                ctx.setLineDash([]);
            });
        }

        const inBox = (p, box) => p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;

        // One detection: analyse the current frame, draw it, update the steady count and the status line, and take the
        // picture when auto is on and everything has held still long enough
        function tick() {
            if (!running) return;
            const next = () => { if (running) timer = setTimeout(tick, DETECT_EVERY_MS); };
            if (document.hidden || video.readyState < 2 || !video.videoWidth) { next(); return; }

            const k = Math.min(1, DETECT_DIM / Math.max(video.videoWidth, video.videoHeight));
            small.width = Math.max(1, Math.round(video.videoWidth * k));
            small.height = Math.max(1, Math.round(video.videoHeight * k));
            smallCtx.drawImage(video, 0, 0, small.width, small.height);
            const img = smallCtx.getImageData(0, 0, small.width, small.height);

            const grid = sample(img);
            const still = changeFrom(grid) <= DIFF_LIMIT;
            previousGrid = grid;
            const result = DominoTiles.detect(img, { tileColor: options.getTileColor() });
            const changed = track(result.tiles, still);
            const tiles = confirmed();
            // A touching-tiles box over a tile already tracked is a missed frame, not a problem to report
            const uncertain = result.uncertain.filter(u => !tiles.some(t => inBox(t.center, u.box)));
            draw({ tiles, uncertain }, small.width, small.height);
            steadyTicks = still && !changed && tiles.length ? steadyTicks + 1 : 0;

            const count = tiles.length;
            if (!count) {
                setStatus('No tiles found. Spread them out on a plain surface.', 'searching');
            } else if (uncertain.length) {
                setStatus(count + (count === 1 ? ' tile' : ' tiles') + '. Some touch side by side: spread them apart.', 'warn');
            } else if (steadyTicks > 0) {
                const hold = options.isAuto() ? ' Hold steady...' : ' Steady.';
                setStatus(count + (count === 1 ? ' tile.' : ' tiles.') + hold, 'steady');
            } else {
                setStatus(count + (count === 1 ? ' tile.' : ' tiles.') + ' Hold the camera still.', 'moving');
            }

            if (options.isAuto() && steadyTicks >= STEADY_TICKS && Date.now() >= cooldownUntil && !uncertain.length) {
                capture();
                return;
            }
            next();
        }

        // Takes the picture now: a full-size frame (at most FULL_MAX_DIM on its long side) as a canvas, with the tracked
        // tiles in its coordinates (none when the camera has moved since they were found), then stops the camera
        function capture() {
            if (!running || !video.videoWidth) return null;
            const k = Math.min(1, FULL_MAX_DIM / Math.max(video.videoWidth, video.videoHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(video.videoWidth * k));
            canvas.height = Math.max(1, Math.round(video.videoHeight * k));
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            cooldownUntil = Infinity;
            let tiles = [];
            if (previousGrid) {
                smallCtx.drawImage(video, 0, 0, small.width, small.height);
                if (changeFrom(sample(smallCtx.getImageData(0, 0, small.width, small.height))) <= DIFF_LIMIT) {
                    const up = canvas.width / small.width;
                    const scaled = q => ({ x: q.x * up, y: q.y * up });
                    tiles = confirmed().map(t => Object.assign({}, t, {
                        center: scaled(t.center),
                        corners: { tl: scaled(t.corners.tl), tr: scaled(t.corners.tr), br: scaled(t.corners.br), bl: scaled(t.corners.bl) }
                    }));
                }
            }
            stop();
            options.onCapture(canvas, tiles);
            return canvas;
        }

        return { start, stop, capture, isRunning: () => running };
    }

    return { VERSION: DOMINO_LIVE_VERSION, create };
})();
