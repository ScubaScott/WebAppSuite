// Scorepad line chart: dependency-free SVG with one line per player, above and below zero.
const SCOREPAD_CHART_VERSION = "1.0";

const ScorepadChart = (() => {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const W = 640;
    const H = 340;
    const MARGIN = { left: 76, right: 16, top: 16, bottom: 36 };

    function el(tag, attrs) {
        const node = document.createElementNS(SVG_NS, tag);
        Object.keys(attrs || {}).forEach(k => node.setAttribute(k, attrs[k]));
        return node;
    }

    // A tidy y axis that always includes zero: { min, max, step }
    function niceScale(low, high) {
        const lo = Math.min(0, low);
        const hi = Math.max(0, high);
        const rough = ((hi - lo) || 10) / 4;
        const pow = Math.pow(10, Math.floor(Math.log10(rough)));
        const step = [1, 2, 2.5, 5, 10].map(m => m * pow).find(s => s >= rough);
        const min = Math.floor(lo / step) * step;
        const max = Math.ceil(hi / step) * step;
        return { min, max: max > min ? max : min + step * 4, step };
    }

    // data: { rounds, series: [{ color, values: [number|null] }], selected, format(value), onRoundClick(index) }
    function render(svg, data) {
        svg.replaceChildren();
        svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

        const plotW = W - MARGIN.left - MARGIN.right;
        const plotH = H - MARGIN.top - MARGIN.bottom;
        const rounds = Math.max(1, data.rounds);
        const all = data.series.flatMap(s => s.values.filter(v => v !== null));
        // Horizontal position of round i; a single round sits in the middle
        const xAt = i => MARGIN.left + (rounds === 1 ? plotW / 2 : (plotW * i) / (rounds - 1));
        const scale = niceScale(Math.min(0, ...all), Math.max(0, ...all));
        const yAt = v => MARGIN.top + plotH - ((v - scale.min) / (scale.max - scale.min)) * plotH;
        const columnW = rounds === 1 ? plotW : plotW / (rounds - 1);

        // Band behind the current round
        const bandX = Math.max(MARGIN.left, xAt(data.selected) - columnW / 2);
        const bandW = Math.min(columnW, MARGIN.left + plotW - bandX);
        svg.appendChild(el('rect', { x: bandX, y: MARGIN.top, width: bandW, height: plotH, class: 'chart-band' }));

        // Grid lines and signed y-axis labels; the zero line is drawn stronger
        const steps = Math.round((scale.max - scale.min) / scale.step);
        for (let n = 0; n <= steps; n++) {
            const v = scale.min + n * scale.step;
            const y = yAt(v);
            const zero = Math.abs(v) < scale.step / 2;
            svg.appendChild(el('line', { x1: MARGIN.left, x2: W - MARGIN.right, y1: y, y2: y, class: zero ? 'chart-zero' : 'chart-grid' }));
            const label = el('text', { x: MARGIN.left - 8, y: y + 7, class: 'chart-label', 'text-anchor': 'end' });
            label.textContent = data.format(v);
            svg.appendChild(label);
        }

        // Round numbers, thinned out so they never overlap
        const labelEvery = Math.max(1, Math.ceil(rounds / 12));
        for (let i = 0; i < rounds; i += labelEvery) {
            const label = el('text', { x: xAt(i), y: H - 8, class: 'chart-label', 'text-anchor': 'middle' });
            label.textContent = String(i + 1);
            svg.appendChild(label);
        }

        data.series.forEach(s => {
            let path = '';
            s.values.forEach((v, i) => {
                if (v === null) return;
                path += (path ? 'L' : 'M') + xAt(i).toFixed(1) + ' ' + yAt(v).toFixed(1);
            });
            if (path) svg.appendChild(el('path', { d: path, class: 'chart-line', stroke: s.color }));
            s.values.forEach((v, i) => {
                if (v === null) return;
                svg.appendChild(el('circle', { cx: xAt(i), cy: yAt(v), r: i === data.selected ? 5 : 3, fill: s.color, class: 'chart-dot' }));
            });
        });

        // Transparent columns capture taps on a round
        for (let i = 0; i < rounds; i++) {
            const x = Math.max(0, xAt(i) - columnW / 2);
            const column = el('rect', { x, y: MARGIN.top, width: Math.min(columnW, W - x), height: plotH + MARGIN.bottom, class: 'chart-hit' });
            column.addEventListener('click', () => data.onRoundClick(i));
            svg.appendChild(column);
        }
    }

    return { VERSION: SCOREPAD_CHART_VERSION, render };
})();
