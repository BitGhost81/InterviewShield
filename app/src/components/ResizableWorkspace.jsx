import { useEffect, useRef, useState } from 'react';

export function ResizableWorkspace({ children, onResize }) {
    const container = useRef(null);
    const [ratio, setRatio] = useState(0.74);
    const drag = useRef(null);
    useEffect(() => {
        let frame;
        const observer = new ResizeObserver(() => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(onResize);
        });
        observer.observe(container.current.firstElementChild);
        return () => { observer.disconnect(); cancelAnimationFrame(frame); };
    }, [onResize]);
    const adjust = value => {
        const available = container.current.clientHeight - 14;
        if (available < 420) return;
        setRatio(Math.max(260 / available, Math.min(1 - 160 / available, value)));
    };
    const finish = event => {
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };
    return <div ref={container} className="candidate-coding interviewer-coding interviewer-resizable"
        style={{ '--editor-share': `${ratio * 100}fr`, '--problem-share': `${(1 - ratio) * 100}fr` }}>
        {children[0]}
        <div className="interviewer-divider" role="separator" tabIndex={0}
            aria-label="Resize code editor and problem panel" aria-orientation="horizontal"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}
            aria-controls="interviewer-editor interviewer-bottom-panel"
            onPointerDown={event => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.currentTarget.focus();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = event.pointerId;
            }}
            onPointerMove={event => {
                if (drag.current !== event.pointerId) return;
                const bounds = container.current.getBoundingClientRect();
                adjust((event.clientY - bounds.top - 7) / (bounds.height - 14));
            }}
            onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={() => { drag.current = null; }}
            onKeyDown={event => {
                if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                adjust(event.key === 'Home' ? 0 : event.key === 'End' ? 1 : ratio + (event.key === 'ArrowUp' ? -0.03 : 0.03));
            }}><span /></div>
        {children[1]}
    </div>;
}
