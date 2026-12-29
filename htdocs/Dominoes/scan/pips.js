// Domino pip counting version identifier
const DOMINO_PIPS_VERSION = '1.9';

// Counts the pips on each half of a straightened 240x120 tile crop (see DominoTiles.extractTile).
// A pip is anything whose color differs from the tile body, so pale pips on a dark tile, dark pips on a light tile
// and every color of a colored set (yellow and orange on ivory differ little in brightness but a lot in color) use the
// same path. Depends on the shared imaging module; every function works on plain RGBA image objects, so the module
// runs in a browser or in Node.
//
// A half of a domino looks the same turned 180 degrees. A counted pip with no partner opposite it is used to look there
// again with looser color thresholds (a pale or glaring pip); a partner found that way is added with recovered: true,
// and a pip still without one flags the half 'asymmetric'.
//
// With pattern layouts (options.layouts, see DominoPatterns.offsets) each half is then fitted to them: a layout with more
// spots than were counted fills them in when the second look confirms every one, a count that fits a layout exactly is
// accepted, and a half that fits none is flagged 'pattern'.
const DominoPips = (() => {

    const CROP_W = 240;
    const CROP_H = 120;
    const MARGIN_X = 10;               // border of the crop ignored, so the tile edge and its rounded corners are never pips
    const MARGIN_Y = 10;

    const LIMITS = {
        minColorDistance: 34,          // a pip's color differs from the body color's direction by at least this (RGB units, 0-441); pale gray pips on ivory differ by about 36
        darkRatio: 0.3,                // a pixel darker than this fraction of the body's brightness is a pip regardless of color
        surroundBlock: 31,             // pale pips: compared with the average brightness of this many pixels around
        surroundRatio: 0.88,           // ...a pip is darker than this fraction of its surroundings...
        bodyRatio: 0.86,               // ...and darker than this fraction of the body's brightness (so shading alone is not a pip)
        darkBodyNorm: 150,             // a body color with a smaller RGB length than this is a dark tile (plain distance is used)
        darkBodyDistance: 70,          // dark tile: a pip differs from the body color by at least this
        highlightReach: 3,             // a highlight pixel must be within this many pixels of a pip pixel to join the pip
        highlightWhiteness: 40,        // ...and whiter than the body: its weakest channel exceeds the body's weakest by this much
        highlightHole: 60,             // a glossy pip's highlight is a hole in its blob; holes up to this many pixels are filled
        minPipArea: 30,                // pixels; smaller blobs are specks
        maxPipArea: 900,
        minPipFill: 0.5,               // blob area / bounding box area (a disc is 0.785)
        minPipAspect: 0.55,
        maxPipAspect: 1.8,
        noiseRatio: 0.35,              // blobs below this fraction of the typical pip area are dropped
        mergeRatio: 1.6,               // blobs above this multiple of the typical pip area are touching pips
        minReferenceArea: 45,          // typical pip area below this means only noise was found
        singlePipFloor: 200,           // a half's typical pip area is never taken as smaller than this (a pip is about 18 px across in the 240x120 crop), so fragments of pale pips cannot shrink it
        bodyShare: 0.35,               // a color covering at least this share of the most common color's area can be the tile body...
        bodyBrighter: 35,              // ...when it is this much brighter (0-255): pips cover more of a crowded half than the body does
        referenceQuantile: 0.4,        // typical pip size: this quantile (0 = smallest, 1 = largest) of the round blobs
        dividerFrom: 90,               // the divider bar is searched for between these columns
        dividerTo: 150,
        dividerCover: 0.55,            // fraction of the tile height a bar column must cover
        dividerMinWidth: 2,            // a bar is a run of covered columns this wide...
        dividerMaxWidth: 18,           // ...up to this wide (a column of pips is also tall, but made of separate round pips)
        dividerPad: 2,                 // columns cleared beyond the bar's own width
        rivetX: 10,                    // blobs this close to the middle of the divider are the center rivet
        rivetY: 16,
        unevenLow: 0.6,                // pips outside this range of the typical size mark the half as uneven
        unevenHigh: 1.5,
        centerReach: 14,               // the symmetry center of a half is within this many pixels of the half's middle
        pairReach: 9,                  // a pip within this many pixels of the opposite spot is another pip's partner
        looseColor: 0.6,               // second look: the color and darkness differences needed are this fraction of normal
        evidenceFill: 0.6,             // second look: this much of the spot must differ from the body...
        evidenceRing: 0.6,             // ...and less than this much of the ring around it
        spotClearance: 1.7,            // an uncounted layout spot is at least this many pip radii from every counted pip
        patternReach: 9,               // a pip within this many pixels of a layout spot is that spot
        spreadMin: 24,                 // a layout's outer spots lie this to...
        spreadMax: 48,                 // ...this many pixels from the middle of the half
        spreadSkew: 10                 // ...and the two directions differ by at most this much
    };

    function median(values) {
        if (!values.length) return 0;
        const sorted = values.slice().sort((a, b) => a - b);
        const mid = sorted.length >> 1;
        return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    // Median color of the crop inside its margins: the tile body, since pips cover a minority of it. Used for the
    // polarity label only. Returns [r, g, b].
    function bodyColorOf(crop) {
        const channels = [[], [], []];
        for (let y = MARGIN_Y; y < crop.height - MARGIN_Y; y += 2) {
            for (let x = MARGIN_X; x < crop.width - MARGIN_X; x += 2) {
                const p = (y * crop.width + x) * 4;
                for (let c = 0; c < 3; c++) channels[c].push(crop.data[p + c]);
            }
        }
        return channels.map(median);
    }

    // The dominant color of one half of the crop (inside its margins): the tile body. Colors are counted in a coarse
    // 3-D histogram. A cell's score also counts its neighbors, because shaded ivory spreads over several adjacent cells
    // while a pip is one tight color and would otherwise out-vote it. The best cell and its neighbors give the color, so
    // pips (a minority of the half) cannot outvote the body the way they would a median or an average.
    // Returns [r, g, b].
    function dominantColor(crop, x0, x1) {
        const cells = new Map();
        const keyOf = (r, g, b) => (r << 8) | (g << 4) | b;
        for (let y = MARGIN_Y; y < crop.height - MARGIN_Y; y += 2) {
            for (let x = x0; x < x1; x += 2) {
                const p = (y * crop.width + x) * 4;
                const r = crop.data[p] >> 4, g = crop.data[p + 1] >> 4, b = crop.data[p + 2] >> 4;
                const key = keyOf(r, g, b);
                let cell = cells.get(key);
                if (!cell) { cell = { r, g, b, n: 0, sr: 0, sg: 0, sb: 0 }; cells.set(key, cell); }
                cell.n++; cell.sr += crop.data[p]; cell.sg += crop.data[p + 1]; cell.sb += crop.data[p + 2];
            }
        }
        const scored = [];
        cells.forEach(cell => {
            let n = 0, sr = 0, sg = 0, sb = 0;
            for (let dr = -1; dr <= 1; dr++) {
                for (let dg = -1; dg <= 1; dg++) {
                    for (let db = -1; db <= 1; db++) {
                        const near = cells.get(keyOf(cell.r + dr, cell.g + dg, cell.b + db));
                        if (near) { n += near.n; sr += near.sr; sg += near.sg; sb += near.sb; }
                    }
                }
            }
            scored.push({ n, sr, sg, sb, lum: (sr + sg + sb) / (3 * n) });
        });
        if (!scored.length) return [128, 128, 128];
        let best = scored.reduce((a, b) => (b.n > a.n ? b : a));
        // A half packed with dark pips (a 12 of dark purple covers more of the half than the ivory does) has the pip color
        // as its most common color. A clearly brighter color that still covers a good share of the half is the body.
        const floor = LIMITS.bodyShare * best.n;
        scored.forEach(c => { if (c.n >= floor && c.lum > best.lum + LIMITS.bodyBrighter && c.lum > scored.filter(o => o.n >= floor).reduce((m, o) => Math.max(m, o.lum), 0) - 1e-9) best = c; });
        return [best.sr / best.n, best.sg / best.n, best.sb / best.n];
    }

    // Mask (255 where a pixel is a pip candidate). For a light tile a pixel is a pip when its color differs from the
    // body color in direction (the part of it not along the body color's own direction in RGB space): shadow only scales
    // the body color along that direction, so shading does not count, while any other color does. A pixel much darker than
    // the body is also a pip (black pips are along every direction). For a dark tile the plain color distance is used.
    // The two halves each use their own body color, so a tile lying half in shadow is handled.
    // limits defaults to LIMITS; the second look passes looser color thresholds
    function pipMask(crop, limits = LIMITS) {
        const w = crop.width, h = crop.height;
        const smooth = [0, 1, 2].map(c => {
            const g = { width: w, height: h, data: new Uint8Array(w * h) };
            for (let i = 0, p = c; i < g.data.length; i++, p += 4) g.data[i] = crop.data[p];
            return Imaging.gaussianBlur(g, 3);
        });
        // Brightness of every pixel against the average of its surroundings: pale gray pips share the body's color
        // direction and differ mainly in brightness, but they are darker than the ivory around them, shading or not
        const lum = { width: w, height: h, data: new Uint8Array(w * h) };
        for (let i = 0; i < lum.data.length; i++) lum.data[i] = (smooth[0].data[i] + smooth[1].data[i] + smooth[2].data[i]) / 3;
        const surround = Imaging.boxMean(lum, LIMITS.surroundBlock);
        const half = [dominantColor(crop, MARGIN_X, w >> 1), dominantColor(crop, w >> 1, w - MARGIN_X)].map(body => {
            const norm = Math.hypot(body[0], body[1], body[2]) || 1;
            return { body, norm, unit: body.map(v => v / norm), dark: norm < LIMITS.darkBodyNorm };
        });
        const out = new Uint8Array(w * h);
        for (let y = MARGIN_Y; y < h - MARGIN_Y; y++) {
            for (let x = MARGIN_X; x < w - MARGIN_X; x++) {
                const i = y * w + x;
                const b = half[x < (w >> 1) ? 0 : 1];
                const r = smooth[0].data[i], g = smooth[1].data[i], bl = smooth[2].data[i];
                if (b.dark) {
                    const d = Math.hypot(r - b.body[0], g - b.body[1], bl - b.body[2]);
                    if (d >= limits.darkBodyDistance) out[i] = 255;
                    continue;
                }
                const mag = Math.hypot(r, g, bl);
                const along = r * b.unit[0] + g * b.unit[1] + bl * b.unit[2];
                const off = Math.sqrt(Math.max(0, mag * mag - along * along));
                const bodyLum = (b.body[0] + b.body[1] + b.body[2]) / 3;
                const darkerThanAround = lum.data[i] < limits.surroundRatio * surround[i] && lum.data[i] < limits.bodyRatio * bodyLum;
                if (off >= limits.minColorDistance || mag < limits.darkRatio * b.norm || darkerThanAround) out[i] = 255;
            }
        }
        joinHighlights(out, smooth, half, w, h);
        return Imaging.fillHoles({ width: w, height: h, data: out }, LIMITS.highlightHole);
    }

    // A glossy pip has a white highlight that can split it into two crescents. Pixels clearly whiter than the body
    // that lie within a few pixels of a pip pixel are added to the pip, which closes the highlight; bright sheen out on
    // the bare tile is not near any pip pixel and stays untouched. Changes the mask in place.
    function joinHighlights(mask, smooth, half, w, h) {
        const reach = LIMITS.highlightReach;
        const near = new Uint8Array(w * h);
        for (let y = MARGIN_Y; y < h - MARGIN_Y; y++) {
            for (let x = MARGIN_X; x < w - MARGIN_X; x++) {
                if (mask[y * w + x] !== 255) continue;
                for (let dy = -reach; dy <= reach; dy++) {
                    for (let dx = -reach; dx <= reach; dx++) {
                        const xx = x + dx, yy = y + dy;
                        if (xx >= MARGIN_X && xx < w - MARGIN_X && yy >= MARGIN_Y && yy < h - MARGIN_Y) near[yy * w + xx] = 1;
                    }
                }
            }
        }
        for (let y = MARGIN_Y; y < h - MARGIN_Y; y++) {
            for (let x = MARGIN_X; x < w - MARGIN_X; x++) {
                const i = y * w + x;
                if (mask[i] === 255 || !near[i]) continue;
                const b = half[x < (w >> 1) ? 0 : 1];
                // Whiteness: the weakest channel of a highlight is far above the body's weakest channel (ivory is weak in blue)
                const weakest = Math.min(smooth[0].data[i], smooth[1].data[i], smooth[2].data[i]);
                if (weakest - Math.min(b.body[0], b.body[1], b.body[2]) >= LIMITS.highlightWhiteness) mask[i] = 255;
            }
        }
    }

    // Finds the divider bar between the two halves: a run of columns marked from top to bottom. A column of pips is as
    // tall but is broken up by gaps between the round pips, and is wider than a bar run only when several columns of pips
    // touch, which the width limit excludes. Returns { x, half } (center and half width in pixels), or null when no bar
    // stands out (the tile is then split in the middle).
    function findDivider(mask) {
        const { width: w, height: h, data } = mask;
        const span = h - 2 * MARGIN_Y;
        const cover = new Array(w).fill(0);
        for (let x = MARGIN_X; x < w - MARGIN_X; x++) {
            let longest = 0, run = 0;
            for (let y = MARGIN_Y; y < h - MARGIN_Y; y++) {
                run = data[y * w + x] === 255 ? run + 1 : 0;
                if (run > longest) longest = run;
            }
            cover[x] = longest;          // longest unbroken vertical stretch: a bar is unbroken, a column of pips is not
        }
        let best = null;
        let x = LIMITS.dividerFrom;
        while (x <= LIMITS.dividerTo) {
            if (cover[x] < LIMITS.dividerCover * span) { x++; continue; }
            let end = x;
            while (end + 1 <= LIMITS.dividerTo + LIMITS.dividerMaxWidth && cover[end + 1] >= LIMITS.dividerCover * span) end++;
            const width = end - x + 1;
            if (width >= LIMITS.dividerMinWidth && width <= LIMITS.dividerMaxWidth) {
                const score = width * 1000 + cover[Math.round((x + end) / 2)];
                if (!best || score > best.score) best = { score, x: (x + end) / 2, half: width / 2 };
            }
            x = end + 1;
        }
        return best ? { x: best.x, half: best.half } : null;
    }

    // Counts the pips on both halves of a crop. options.tileColor ('auto', 'light', 'dark') only labels the result's
    // polarity; counting does not depend on it. options.setMax (the set's highest pip count) makes a half whose split count
    // would pass it fall back to one pip per blob. Returns { polarity, dividerX, hasDivider, pipArea,
    // left: { pips, flags }, right: { pips, flags } } where each pip is { x, y, r, merged } in crop pixels.
    function analyze(crop, options) {
        const tileColor = (options && options.tileColor) || 'auto';
        const body = bodyColorOf(crop);
        const brightness = (body[0] + body[1] + body[2]) / 3;
        const polarity = tileColor === 'light' || tileColor === 'dark' ? tileColor : (brightness >= 110 ? 'light' : 'dark');

        const mask = pipMask(crop);
        const bar = findDivider(mask);
        const dividerX = bar ? bar.x : crop.width / 2;
        const result = {
            polarity, dividerX, hasDivider: !!bar, pipArea: 0,
            left: { pips: [], flags: [] }, right: { pips: [], flags: [] }
        };

        // The bar itself is not a pip: clear it (with a little padding) before looking for blobs
        const clear = (bar ? bar.half : 3) + LIMITS.dividerPad;
        clearColumns(mask, dividerX, clear);

        const midY = crop.height / 2;
        // With options.debug (an array) every blob is recorded with the reason it was kept or dropped
        const note = (c, reason) => { if (options && options.debug) options.debug.push({ x: c.x, y: c.y, w: c.w, h: c.h, area: c.area, reason }); };
        const candidates = Imaging.connectedComponents(mask, { connectivity: 8 }).filter(c => {
            const aspect = c.w / c.h;
            const fill = c.area / (c.w * c.h);
            if (c.area < LIMITS.minPipArea) { if (c.area > 8) note(c, 'tiny'); return false; }
            if (c.area > LIMITS.maxPipArea) { note(c, 'too-big'); return false; }
            if (fill < LIMITS.minPipFill || aspect < LIMITS.minPipAspect || aspect > LIMITS.maxPipAspect) { note(c, 'shape fill=' + fill.toFixed(2) + ' aspect=' + aspect.toFixed(2)); return false; }
            // The brass rivet in the middle of the divider is not a pip, and neither is anything straddling the divider
            if (Math.abs(c.cx - dividerX) <= LIMITS.rivetX && Math.abs(c.cy - midY) <= LIMITS.rivetY) { note(c, 'rivet'); return false; }
            if (c.x < dividerX - clear && c.x + c.w > dividerX + clear) { note(c, 'straddles'); return false; }
            note(c, 'pip');
            return true;
        });
        if (!candidates.length) return result;

        // Typical pip size, from blobs that look like single round pips. Each half has its own: a tile photographed at an
        // angle shows the half nearer the camera with much larger pips, and one shared size would read those as touching pairs.
        const isRound = c => c.area / (c.w * c.h) >= 0.65 && c.w / c.h > 0.75 && c.w / c.h < 1.33;
        const allReference = referenceSize(candidates.filter(isRound), candidates);
        result.pipArea = allReference;
        if (allReference < LIMITS.minReferenceArea) return result;

        const setMax = options && options.setMax;
        ['left', 'right'].forEach(side => {
            const mine = candidates.filter(c => (c.cx < dividerX) === (side === 'left'));
            if (!mine.length) return;
            const half = result[side];
            // The half's own size, even from one or two blobs: the other half can be photographed at a very different scale
            const own = referenceSize(mine.filter(isRound), mine);
            const reference = Math.max(own >= LIMITS.minReferenceArea ? own : allReference, LIMITS.singlePipFloor);
            let counted = countHalf(mine, reference, true);
            // A set has at most setMax pips on a half. When splitting touching pips pushes the count past that, the blobs
            // were whole pips and the size estimate was too small: count one pip per blob instead.
            if (setMax && counted.pips.length > setMax && counted.merged) counted = countHalf(mine, reference, false);
            half.pips = counted.pips;
            half.flags = counted.flags;
        });

        // Second look at the spots symmetry says should hold a pip
        let loose = null;
        const evidence = (x, y, r) => {
            if (!loose) {
                const f = LIMITS.looseColor;
                loose = pipMask(crop, Object.assign({}, LIMITS, {
                    minColorDistance: LIMITS.minColorDistance * f, darkBodyDistance: LIMITS.darkBodyDistance * f,
                    surroundRatio: 1 - (1 - LIMITS.surroundRatio) * f, bodyRatio: 1 - (1 - LIMITS.bodyRatio) * f
                }));
                clearColumns(loose, dividerX, clear);
            }
            return showsPip(loose, x, y, r);
        };
        const layouts = options && options.layouts;
        ['left', 'right'].forEach(side => {
            const middle = halfMiddle(side, dividerX, crop);
            completeSymmetry(result[side], middle, evidence, setMax);
            if (layouts) matchPattern(result[side], middle, evidence, layouts, setMax);
        });
        return result;
    }

    function clearColumns(mask, center, reach) {
        for (let y = 0; y < mask.height; y++) {
            for (let x = Math.max(0, Math.round(center - reach)); x <= Math.round(center + reach) && x < mask.width; x++) {
                mask.data[y * mask.width + x] = 0;
            }
        }
    }

    const halfMiddle = (side, dividerX, crop) => ({ x: side === 'left' ? dividerX / 2 : (dividerX + crop.width) / 2, y: crop.height / 2 });

    // True when a pip-sized spot at (x, y) differs from the body while its surroundings mostly do not
    function showsPip(mask, x, y, r) {
        const inner = r * 0.7, from = r * 1.4, to = r * 1.8;
        let spot = 0, spotSet = 0, ring = 0, ringSet = 0;
        for (let yy = Math.floor(y - to); yy <= y + to; yy++) {
            for (let xx = Math.floor(x - to); xx <= x + to; xx++) {
                if (xx < 0 || yy < 0 || xx >= mask.width || yy >= mask.height) continue;
                const d = Math.hypot(xx - x, yy - y);
                const set = mask.data[yy * mask.width + xx] === 255 ? 1 : 0;
                if (d <= inner) { spot++; spotSet += set; }
                else if (d >= from && d <= to) { ring++; ringSet += set; }
            }
        }
        return spot > 0 && spotSet / spot >= LIMITS.evidenceFill && (!ring || ringSet / ring < LIMITS.evidenceRing);
    }

    // The point the pips are most symmetric about: among the middle of the half and the midpoints of pip pairs near it,
    // the one giving most pips a partner, the nearest to the middle on a tie
    function symmetryCenter(pips, middle) {
        const options = [middle];
        for (let i = 0; i < pips.length; i++) {
            for (let j = i; j < pips.length; j++) {
                const c = { x: (pips[i].x + pips[j].x) / 2, y: (pips[i].y + pips[j].y) / 2 };
                if (Math.hypot(c.x - middle.x, c.y - middle.y) <= LIMITS.centerReach) options.push(c);
            }
        }
        let best = middle, bestScore = -Infinity;
        options.forEach(c => {
            const paired = pips.length - unpaired(pips, c).length;
            const score = paired * 1000 - Math.hypot(c.x - middle.x, c.y - middle.y);
            if (score > bestScore) { bestScore = score; best = c; }
        });
        return best;
    }

    // The pips with no pip opposite them across the center
    function unpaired(pips, c) {
        return pips.filter(p => !pips.some(q => Math.hypot(q.x - (2 * c.x - p.x), q.y - (2 * c.y - p.y)) <= LIMITS.pairReach));
    }

    // Adds the missing partners when the second look confirms every one of them; otherwise the counts are left alone and
    // the half is flagged, since a partial answer is as likely to come from a stray blob as from a missed pip
    function completeSymmetry(half, middle, evidence, setMax) {
        if (!half.pips.length) return;
        const center = symmetryCenter(half.pips, middle);
        const lonely = unpaired(half.pips, center);
        if (!lonely.length) return;
        const partners = lonely.map(p => ({ x: 2 * center.x - p.x, y: 2 * center.y - p.y, r: p.r, merged: false, recovered: true }));
        if ((!setMax || half.pips.length + partners.length <= setMax) && partners.every(p => evidence(p.x, p.y, p.r))) half.pips.push(...partners);
        else half.flags.push('asymmetric');
    }

    // Turns one half's blobs into pips. A blob much larger than the typical pip is touching pips (one marker per pip along
    // its long side) when allowMerge is set; otherwise every blob is one pip. Returns { pips, flags, merged }.
    function countHalf(blobs, reference, allowMerge) {
        const pips = [], flags = [];
        let merged = false;
        blobs.forEach(c => {
            const ratio = c.area / reference;
            if (ratio < LIMITS.noiseRatio) return;
            if (allowMerge && ratio >= LIMITS.mergeRatio) {
                const count = Math.min(4, Math.round(ratio));
                for (let i = 0; i < count; i++) {
                    const f = (i + 0.5) / count;
                    pips.push({
                        x: c.w >= c.h ? c.x + c.w * f : c.cx,
                        y: c.w >= c.h ? c.cy : c.y + c.h * f,
                        r: Math.sqrt(reference / Math.PI), merged: true
                    });
                }
                merged = true;
                if (!flags.includes('merged')) flags.push('merged');
            } else {
                pips.push({ x: c.cx, y: c.cy, r: Math.sqrt(c.area / Math.PI), merged: false });
                if ((ratio < LIMITS.unevenLow || ratio > LIMITS.unevenHigh) && !flags.includes('uneven')) flags.push('uneven');
            }
        });
        return { pips, flags, merged };
    }

    // Best placing of a layout over the counted pips: every pip on its own spot. Tries the sizes the layout can have
    // and its mirror image. Returns { error, missing: [{x, y}] } or null when the pips do not fit it.
    function fitLayout(pips, center, layout) {
        if (layout.length < pips.length) return null;
        let best = null;
        for (const mirror of [1, -1]) {
            for (let sx = LIMITS.spreadMin; sx <= LIMITS.spreadMax; sx += 2) {
                for (let sy = LIMITS.spreadMin; sy <= LIMITS.spreadMax; sy += 2) {
                    if (Math.abs(sx - sy) > LIMITS.spreadSkew) continue;
                    const free = layout.map(([u, v]) => ({ x: center.x + mirror * u * sx, y: center.y + v * sy }));
                    let error = 0;
                    const fits = pips.every(p => {
                        let pick = -1, nearest = LIMITS.patternReach;
                        free.forEach((q, i) => {
                            const d = Math.hypot(p.x - q.x, p.y - q.y);
                            if (d <= nearest) { nearest = d; pick = i; }
                        });
                        if (pick < 0) return false;
                        error += nearest;
                        free.splice(pick, 1);
                        return true;
                    });
                    if (fits && (!best || error < best.error)) best = { error, missing: free };
                }
            }
        }
        return best;
    }

    // Fits a half to the set's layouts. The largest layout whose uncounted spots all show a pip wins, since a layout is
    // often another with spots left out (8 is 9 without its middle); otherwise an exact fit is accepted as it is.
    function matchPattern(half, middle, evidence, layouts, setMax) {
        if (!half.pips.length) return;
        const center = symmetryCenter(half.pips, middle);
        const radius = median(half.pips.map(p => p.r));
        let exact = false, fill = null;
        Object.keys(layouts).map(Number).filter(n => !setMax || n <= setMax).forEach(n => {
            const fit = fitLayout(half.pips, center, layouts[n]);
            if (!fit) return;
            if (!fit.missing.length) { exact = true; return; }
            if (fill && (fit.missing.length < fill.length)) return;
            // A spot overlapping a counted pip would borrow that pip as its evidence
            const clear = q => half.pips.every(p => Math.hypot(p.x - q.x, p.y - q.y) >= radius * LIMITS.spotClearance);
            if (fit.missing.every(q => clear(q) && evidence(q.x, q.y, radius))) fill = fit.missing;
        });
        const doubts = ['asymmetric', 'pattern'];
        if (fill) half.pips.push(...fill.map(q => ({ x: q.x, y: q.y, r: radius, merged: false, recovered: true })));
        if (fill || exact) half.flags = half.flags.filter(f => !doubts.includes(f));
        else half.flags.push('pattern');
    }

    // A typical single-pip area from a list of blobs: a lower quantile of the round ones (or of all of them when none is
    // round), so a few merged blobs cannot pull the estimate up
    function referenceSize(round, all) {
        const areas = (round.length ? round : all).map(c => c.area).sort((a, b) => a - b);
        return areas.length ? areas[Math.floor((areas.length - 1) * LIMITS.referenceQuantile)] : 0;
    }

    // Order-independent key for a tile: the smaller half first ("3|7" for both 3|7 and 7|3)
    function tileKey(a, b) {
        return Math.min(a, b) + '|' + Math.max(a, b);
    }

    // Sets tile.flags on every tile of a hand. Each tile has left.pips and right.pips arrays.
    // Flags: 'over-max' (a half has more pips than the set allows), 'duplicate' (the same tile appears twice,
    // which a real set cannot do), 'merged' (touching pips were split by size), 'uneven' (pip sizes disagree),
    // 'asymmetric' (a pip has no partner opposite it), 'pattern' (the pips fit no layout of the chosen set).
    function flagTiles(tiles, setMax) {
        const seen = {};
        tiles.forEach(t => {
            const key = tileKey(t.left.pips.length, t.right.pips.length);
            seen[key] = (seen[key] || 0) + 1;
        });
        tiles.forEach(t => {
            const a = t.left.pips.length;
            const b = t.right.pips.length;
            const flags = [];
            if (a > setMax || b > setMax) flags.push('over-max');
            if (seen[tileKey(a, b)] > 1) flags.push('duplicate');
            const halfFlags = (t.left.flags || []).concat(t.right.flags || []);
            if (halfFlags.includes('merged')) flags.push('merged');
            if (halfFlags.includes('uneven')) flags.push('uneven');
            if (halfFlags.includes('asymmetric')) flags.push('asymmetric');
            if (halfFlags.includes('pattern')) flags.push('pattern');
            t.flags = flags;
        });
        return tiles;
    }

    return {
        VERSION: DOMINO_PIPS_VERSION,
        CROP_W, CROP_H, LIMITS,
        analyze, tileKey, flagTiles
    };
})();
