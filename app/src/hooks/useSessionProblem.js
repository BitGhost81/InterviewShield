import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';

const API = import.meta.env.VITE_API_URL || '/api';
export function useSessionProblem(sessionCode, token, enabled) {
    const [snapshot, setSnapshot] = useState(null);
    const [error, setError] = useState('');
    const refreshRef = useRef(null);
    const accept = useCallback(value => {
        setSnapshot(previous => !previous || previous.sessionCode !== sessionCode || value.revision >= previous.value.revision
            ? { sessionCode, value } : previous);
    }, [sessionCode]);
    const refresh = useCallback(() => refreshRef.current?.(), []);
    useEffect(() => {
        if (!enabled || !sessionCode || !token) return;
        const controller = new AbortController();
        let pending = false;
        let queued = false;
        const read = async () => {
            if (pending) { queued = true; return; }
            pending = true;
            try {
                const { data } = await axios.get(`${API}/sessions/${sessionCode}/problem`, {
                    headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, timeout: 10000,
                });
                if (!controller.signal.aborted) { accept(data); setError(''); }
            } catch {
                if (!controller.signal.aborted) setError('Problem updates unavailable. Retrying automatically.');
            } finally {
                pending = false;
                if (queued && !controller.signal.aborted) { queued = false; read(); }
            }
        };
        refreshRef.current = read;
        read();
        // Recover missed announcements, including a save followed by a browser disconnect.
        const timer = window.setInterval(read, 15000);
        window.addEventListener('online', read);
        return () => {
            controller.abort();
            clearInterval(timer);
            window.removeEventListener('online', read);
            refreshRef.current = null;
        };
    }, [sessionCode, token, enabled, accept]);
    return { problem: snapshot?.sessionCode === sessionCode ? snapshot.value : null, error, refresh, accept };
}
