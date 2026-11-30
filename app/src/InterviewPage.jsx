import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import Editor from '@monaco-editor/react';
import { ref, get, onValue, update, increment, runTransaction, serverTimestamp } from 'firebase/database';
import { useFirebaseSession } from './hooks/useFirebaseSession';
import { createCodeBackup, mayRecoverCode, nextBackupValue } from './firebase/reliability';
import axios from 'axios';
import { useRealtimeSession } from './hooks/useRealtimeSession';
import { MESSAGE_TYPES } from './realtime/messages';
import { useWebRTCCall } from './hooks/useWebRTCCall';
import { ConnectionStatus } from './components/ConnectionStatus';
import { VideoCallPanel } from './components/VideoCallPanel';
import { DismissibleWarning } from './components/DismissibleWarning';
import './candidate-workspace.css';
import { useSessionProblem } from './hooks/useSessionProblem';

const API = import.meta.env.VITE_API_URL || '/api';

export default function InterviewPage() {
    const { sessionCode } = useParams();
    const [session, setSession] = useState(null);
    const [sessionError, setSessionError] = useState('');
    const [editorRef, setEditorRef] = useState(null);
    const [tabSwitches, setTabSwitches] = useState(0);
    
    const candidateId = parseInt(localStorage.getItem('userId'));
    const token = localStorage.getItem('token');
    const problemState = useSessionProblem(sessionCode, token, Boolean(session));
    const [output, setOutput] = useState('');
    const [showConsole, setShowConsole] = useState(true);
    const initialFullscreen = typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false;
    const [isFullscreenLocked, setIsFullscreenLocked] = useState(initialFullscreen);
    const [focusWarning, setFocusWarning] = useState(null);
    const isFullscreenRef = useRef(initialFullscreen);
    const isAwayRef = useRef(false);
    const codeVersionRef = useRef(0);
    const realtimeSendRef = useRef(null);
    const webRtcSignalRef = useRef(null);
    const activeSessionCode = session?.status === 'ACTIVE' ? sessionCode : null;
    const firebase = useFirebaseSession(activeSessionCode, token);
    const firebaseDatabase = firebase.connection?.database;
    const firebaseUid = firebase.connection?.uid;
    const [firebaseWarning, setFirebaseWarning] = useState('');
    const backupRef = useRef(null);
    const editedSinceMountRef = useRef(false);
    const suppressEditorRef = useRef(false);
    const focusCountRef = useRef(0);
    const pendingFocusRef = useRef(0);
    const flushFocusRef = useRef(null);
    const focusWarningTimerRef = useRef(null);
    const lastLogIdRef = useRef(null);
    const publishSavedRef = useRef(null);
    const notifyActivitySaved = useCallback(response => {
        lastLogIdRef.current = response.data.id;
        realtimeSendRef.current?.(MESSAGE_TYPES.ACTIVITY_SAVED, {});
        publishSavedRef.current?.();
    }, []);

    const sendCodeSnapshot = useCallback(() => {
        if (!editorRef) return;
        realtimeSendRef.current?.(MESSAGE_TYPES.CODE_SNAPSHOT, {
            version: codeVersionRef.current,
            content: editorRef.getValue(),
        });
    }, [editorRef]);

    const { status: realtimeStatus, presence, send: sendRealtime } = useRealtimeSession({
        sessionCode: activeSessionCode,
        role: 'candidate',
        token,
        onMessage: (message) => {
            if ([MESSAGE_TYPES.PROBLEM_UPDATED, MESSAGE_TYPES.PRESENCE].includes(message.type)) problemState.refresh();
            if (message.type === MESSAGE_TYPES.ERROR && message.payload?.code === 'session_ended') {
                setSession((prev) => ({ ...(prev || {}), status: 'ENDED' }));
                setSessionError('This interview session has ended.');
                return;
            }

            if (message.type === MESSAGE_TYPES.PRESENCE && message.payload?.interviewerConnected) {
                sendCodeSnapshot();
            }

            if (message.type === MESSAGE_TYPES.CODE_RESYNC) {
                sendCodeSnapshot();
            }

            if ([MESSAGE_TYPES.WEBRTC_OFFER, MESSAGE_TYPES.WEBRTC_ANSWER, MESSAGE_TYPES.WEBRTC_ICE_CANDIDATE].includes(message.type)) {
                webRtcSignalRef.current?.(message);
            }
        },
    });



    const call = useWebRTCCall({
        isInitiator: true,
        peerConnected: Boolean(presence?.interviewerConnected),
        sendSignal: sendRealtime,
    });

    useEffect(() => {
        webRtcSignalRef.current = call.handleSignal;
    }, [call.handleSignal]);

    useEffect(() => {
        realtimeSendRef.current = sendRealtime;
    }, [sendRealtime]);

    useEffect(() => {
        if (realtimeStatus === 'connected') {
            sendCodeSnapshot();
        }
    }, [realtimeStatus, editorRef, sendCodeSnapshot]);

    // Load session details
    useEffect(() => {
        const headers = { Authorization: `Bearer ${token}` };
        axios.get(`${API}/sessions/${sessionCode}`, { headers })
            .then(res => {
                setSession(res.data);
                if (res.data?.status && res.data.status !== 'ACTIVE') {
                    setSessionError(`This interview session is ${res.data.status.toLowerCase()} and can no longer be joined.`);
                } else {
                    setSessionError('');
                }
            })
            .catch(() => setSessionError('Session not found'));
    }, [sessionCode, token]);

    // Helper to request fullscreen mode
    const requestFullscreenMode = useCallback(() => {
        if (document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(() => {
                setIsFullscreenLocked(false);
                isFullscreenRef.current = false;
            });
        }
    }, []);

    // Fullscreen lock effect
    useEffect(() => {
        if (session?.status !== 'ACTIVE') return;
        const headers = { Authorization: `Bearer ${token}` };

        const handleFullscreenChange = () => {
            const isCurrentlyFullscreen = Boolean(document.fullscreenElement);
            if (!isCurrentlyFullscreen && isFullscreenRef.current) {
                isFullscreenRef.current = false;
                setIsFullscreenLocked(false);
                const timestamp = new Date().toISOString();

                axios.post(`${API}/logs`, {
                    sessionCode,
                    eventType: 'FULLSCREEN_EXIT',
                    eventData: timestamp,
                }, { headers }).then(notifyActivitySaved).catch(() => {});

                realtimeSendRef.current?.(MESSAGE_TYPES.FULLSCREEN_EXIT, {
                    candidateId,
                    occurredAt: timestamp,
                });
            } else if (isCurrentlyFullscreen && !isFullscreenRef.current) {
                isFullscreenRef.current = true;
                setIsFullscreenLocked(true);
                const timestamp = new Date().toISOString();

                axios.post(`${API}/logs`, {
                    sessionCode,
                    eventType: 'FULLSCREEN_RESTORE',
                    eventData: timestamp,
                }, { headers }).then(notifyActivitySaved).catch(() => {});

                realtimeSendRef.current?.(MESSAGE_TYPES.FULLSCREEN_RESTORE, {
                    candidateId,
                    occurredAt: timestamp,
                });
            }
        };

        document.addEventListener('fullscreenchange', handleFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
    }, [sessionCode, candidateId, token, session?.status, notifyActivitySaved]);

    // Focus & Visibility integrity detection (deduplicated)
    useEffect(() => {
        if (session?.status !== 'ACTIVE') return;
        const headers = { Authorization: `Bearer ${token}` };

        const handleAway = () => {
            if (isAwayRef.current) return;
            isAwayRef.current = true;
            const timestamp = new Date().toISOString();

            axios.post(`${API}/logs`, {
                sessionCode,
                eventType: 'FOCUS_LOST',
                eventData: timestamp,
            }, { headers }).then(notifyActivitySaved).catch(() => {});

            pendingFocusRef.current += 1;
            focusCountRef.current += 1;
            flushFocusRef.current?.(timestamp);

            realtimeSendRef.current?.(MESSAGE_TYPES.FOCUS_LOST, {
                candidateId,
                occurredAt: timestamp,
                count: focusCountRef.current,
            });

            setTabSwitches(focusCountRef.current);
        };

        const handleReturn = () => {
            if (!isAwayRef.current) return;
            isAwayRef.current = false;
            const timestamp = new Date().toISOString();

            realtimeSendRef.current?.(MESSAGE_TYPES.FOCUS_RETURN, {
                candidateId,
                occurredAt: timestamp,
            });

            setFocusWarning('Interview activity detected outside the interview window.');
            clearTimeout(focusWarningTimerRef.current);
            focusWarningTimerRef.current = setTimeout(() => setFocusWarning(null), 4000);
        };

        const handleVisibilityChange = () => {
            if (document.hidden) {
                handleAway();
            } else {
                handleReturn();
            }
        };

        const handleWindowBlur = () => {
            handleAway();
        };

        const handleWindowFocus = () => {
            handleReturn();
        };

        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('blur', handleWindowBlur);
        window.addEventListener('focus', handleWindowFocus);

        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('blur', handleWindowBlur);
            window.removeEventListener('focus', handleWindowFocus);
            clearTimeout(focusWarningTimerRef.current);
        };
    }, [sessionCode, candidateId, token, session?.status, notifyActivitySaved]);




    // WebSocket remains the primary live path; backup writes do not depend on send success.
    const handleEditorMount = (editor) => {
        editedSinceMountRef.current = false;
        setEditorRef(editor);
    };

    useEffect(() => {
        if (!editorRef) return;
        const subscription = editorRef.onDidChangeModelContent((event) => {
            if (suppressEditorRef.current) return;
            editedSinceMountRef.current = true;
            const previousVersion = codeVersionRef.current;
            codeVersionRef.current += 1;
            realtimeSendRef.current?.(MESSAGE_TYPES.CODE_DELTA, {
                previousVersion,
                version: codeVersionRef.current,
                changes: event.changes,
            });
            backupRef.current?.schedule(editorRef.getValue());
        });
        return () => subscription.dispose();
    }, [editorRef]);

    useEffect(() => {
        if (!editorRef || !firebaseDatabase || !firebaseUid) return;
        let active = true;
        let backup;
        let recoveryTimer;
        const docRef = ref(firebaseDatabase, `documents/${sessionCode}`);
        const recover = () => get(docRef).then(snapshot => {
            if (!active) return;
            const data = snapshot.val();
            if (mayRecoverCode(editedSinceMountRef.current, data)) {
                suppressEditorRef.current = true;
                try { editorRef.setValue(data.content); } finally { suppressEditorRef.current = false; }
                sendCodeSnapshot();
            }
            backup = createCodeBackup({
                initialRevision: Number(data?.revision) || 0,
                write: async (content, revision, isClosed) => {
                    const result = await runTransaction(docRef,
                        current => nextBackupValue(current, revision, content, firebaseUid, serverTimestamp(), isClosed()),
                        { applyLocally: false });
                    return result.committed;
                },
                onError: warning => { if (active) setFirebaseWarning(warning); },
            });
            backupRef.current = backup;
            backup.schedule(editorRef.getValue());
        }).catch(() => {
            if (active) {
                setFirebaseWarning('Firebase recovery unavailable; current editor is preserved.');
                recoveryTimer = setTimeout(recover, 5000);
            }
        });
        void recover();
        return () => {
            active = false;
            clearTimeout(recoveryTimer);
            backup?.close();
            if (backupRef.current === backup) backupRef.current = null;
        };
    }, [editorRef, firebaseDatabase, firebaseUid, sessionCode, sendCodeSnapshot]);

    useEffect(() => {
        if (!firebaseDatabase || !firebaseUid) return;
        let active = true;
        let writing = false;
        let retryTimer;
        const alertRef = ref(firebaseDatabase, `alerts/${sessionCode}/${firebaseUid}`);
        const publishSaved = () => {
            if (!lastLogIdRef.current) return;
            update(alertRef, { lastLogId: lastLogIdRef.current, tabSwitches: increment(0), lastAlert: new Date().toISOString() })
                .catch(() => { if (active) setFirebaseWarning('Saved activity could not notify the live report.'); });
        };
        publishSavedRef.current = publishSaved;
        publishSaved();
        const flush = (timestamp = new Date().toISOString()) => {
            if (!active || writing) return;
            const count = pendingFocusRef.current;
            if (!count) return;
            writing = true;
            pendingFocusRef.current = 0;
            update(alertRef, { tabSwitches: increment(count), lastAlert: timestamp })
                .then(() => { writing = false; if (active) flush(); })
                .catch(() => {
                    writing = false;
                    pendingFocusRef.current += count;
                    if (active) {
                        setFirebaseWarning('Firebase alert history could not be saved; retrying.');
                        retryTimer = setTimeout(flush, 5000);
                    }
                });
        };
        flushFocusRef.current = flush;
        const unsubscribe = onValue(alertRef, snapshot => {
            if (!active) return;
            focusCountRef.current = Math.max(focusCountRef.current, (Number(snapshot.val()?.tabSwitches) || 0) + pendingFocusRef.current);
            setTabSwitches(focusCountRef.current);
        }, () => { if (active) setFirebaseWarning('Firebase alert history unavailable.'); });
        flush();
        return () => {
            active = false;
            clearTimeout(retryTimer);
            unsubscribe();
            if (flushFocusRef.current === flush) flushFocusRef.current = null;
            if (publishSavedRef.current === publishSaved) publishSavedRef.current = null;
        };
    }, [firebaseDatabase, firebaseUid, sessionCode]);

    const [submitStatus, setSubmitStatus] = useState('idle');
    const [submitNotification, setSubmitNotification] = useState(null);

    // Submit code
    const submitCode = async () => {
        if (!editorRef || submitStatus === 'submitting') return;
        const code = editorRef.getValue();
        const headers = { Authorization: `Bearer ${token}` };
        setSubmitStatus('submitting');
        try {
            const saved = await axios.post(`${API}/logs`, {
                sessionCode,
                eventType: 'CODE_SUBMIT',
                eventData: code
            }, { headers });
            notifyActivitySaved(saved);
            setSubmitStatus('success');
            setSubmitNotification({ type: 'success', message: 'Code submitted successfully!' });
            setTimeout(() => setSubmitNotification(null), 4000);
            setTimeout(() => setSubmitStatus('idle'), 3000);
        } catch {
            setSubmitStatus('error');
            setSubmitNotification({ type: 'error', message: 'Submission failed. Please try again.' });
            setTimeout(() => setSubmitNotification(null), 4000);
            setTimeout(() => setSubmitStatus('idle'), 3000);
        }
    };
    //run code
    const runCode = async () => {
        if (!editorRef) return;
        const userCode = editorRef.getValue();
        const consoleOutput = await runInSandbox(userCode);
        setOutput(consoleOutput);
        setShowConsole(true);
    };

    const runInSandbox = (userCode) => {
        return new Promise((resolve) => {
            const iframe = document.createElement('iframe');
            const timeoutMs = 3000;
            const safeUserCode = JSON.stringify(userCode).replaceAll('</', '<\\/');
            const script = `
                const send = (payload) => parent.postMessage({ type: 'run-code-result', payload }, '*');
                let consoleOutput = '';
                console.log = (...args) => {
                    consoleOutput += args.map(String).join(' ') + '\\n';
                };
                const blockedPrint = () => {
                    throw new Error('Browser print is not available in Run Code. Use console.log(...) for output.');
                };
                Object.defineProperty(window, 'print', { value: blockedPrint, writable: false });
                try {
                    const result = (0, eval)(${safeUserCode});
                    if (result !== undefined) consoleOutput += '\\nReturned: ' + String(result) + '\\n';
                    send({ output: consoleOutput });
                } catch (err) {
                    send({ output: consoleOutput + '\\nError: ' + err.message + '\\n' });
                }
            `;
            let settled = false;

            const cleanup = () => {
                window.removeEventListener('message', handleMessage);
                iframe.remove();
            };

            const finish = (value) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(value);
            };

            const timer = setTimeout(() => {
                finish('Error: Code execution timed out');
            }, timeoutMs);

            const handleMessage = (event) => {
                if (event.source !== iframe.contentWindow || event.data?.type !== 'run-code-result') return;
                clearTimeout(timer);
                finish(event.data.payload.output || '// No output yet');
            };

            iframe.sandbox = 'allow-scripts';
            iframe.style.display = 'none';
            iframe.srcdoc = `<script>${script}</` + 'script>';
            window.addEventListener('message', handleMessage);
            document.body.appendChild(iframe);
        });
    };

    if (!session && !sessionError) {
        return (
            <div className="min-h-screen text-white relative flex items-center justify-center px-4">
                <div className="glass rounded-[24px] p-8 max-w-md w-full text-center border border-white/15">
                    <div className="text-mint text-[11px] font-bold uppercase tracking-widest mb-2">CodeLock</div>
                    <h1 className="font-display font-bold text-2xl mb-3">Loading Session</h1>
                    <p className="text-white/65 text-sm">Checking whether this interview is active...</p>
                </div>
            </div>
        );
    }

    if (sessionError) {
        return (
            <div className="min-h-screen text-white relative flex items-center justify-center px-4">
                <div className="glass rounded-[24px] p-8 max-w-md w-full text-center border border-white/15">
                    <div className="text-mint text-[11px] font-bold uppercase tracking-widest mb-2">CodeLock</div>
                    <h1 className="font-display font-bold text-2xl mb-3">Session Unavailable</h1>
                    <p className="text-white/65 text-sm mb-6">{sessionError}</p>
                    <Link to="/dashboard" className="button-primary inline-flex px-5 py-2 text-xs font-semibold">
                        Back to Dashboard
                    </Link>
                </div>
            </div>
        );
    }

    return (
        <div className="candidate-workspace">
            <a className="candidate-skip" href="#candidate-editor">Skip to code editor</a>
            <header className="candidate-header">
                <Link to="/" className="candidate-brand">
                    <span className="candidate-brand-mark">
                        <svg width="23" height="25" viewBox="0 0 20 22" fill="none" aria-hidden="true">
                            <path d="M10 1 18.5 4.7v5.7c0 4.7-3.6 8.6-8.5 10C5.1 19 1.5 15.1 1.5 10.4V4.7L10 1Z" stroke="currentColor" strokeWidth="1.5" />
                            <path d="m5.7 10.6 2.7 2.7 5.8-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                    </span>
                    <span>CodeLock</span>
                </Link>
                <div className="candidate-session-pill">
                    <span>Session:</span>
                    <strong title={session?.title}>{session?.title || sessionCode}</strong>
                </div>
                <div className="candidate-connection" aria-label="Relay and participant connection status">
                    <ConnectionStatus realtimeStatus={realtimeStatus} presence={presence} />
                </div>
                <span className="candidate-role">Candidate workspace</span>
                <div className="candidate-actions">
                    <button onClick={runCode} className="candidate-button"><span aria-hidden="true">▷</span> Run Code</button>
                    <button onClick={submitCode} className="candidate-button candidate-button-primary">
                        Submit Code <span aria-hidden="true">↗</span>
                    </button>
                </div>
            </header>

            {(firebase.error || firebaseWarning) && (
                <DismissibleWarning key={firebase.error || firebaseWarning}>{firebase.error || firebaseWarning}</DismissibleWarning>
            )}
            {tabSwitches > 0 && (
                <DismissibleWarning key={tabSwitches}>
                    ⚠️ {tabSwitches} window focus loss{tabSwitches > 1 ? 'es' : ''}
                </DismissibleWarning>
            )}

            <main className="candidate-layout">
                <aside className="candidate-sidebar" aria-label="Interview session and video">
                    <VideoCallPanel {...call} variant="candidate" remoteLabel="Interviewer" />
                    <section className="candidate-panel candidate-details" aria-labelledby="candidate-details-title">
                        <h2 id="candidate-details-title"><span aria-hidden="true">▣</span> Session Details</h2>
                        <dl>
                            <div><dt>Title</dt><dd>{session?.title || 'Loading problem...'}</dd></div>
                            <div><dt>Role</dt><dd>Candidate</dd></div>
                            <div><dt>Session Code</dt><dd className="candidate-code">{sessionCode}</dd></div>
                        </dl>
                    </section>
                </aside>

                <div className="candidate-coding">
                    <section className="candidate-panel candidate-editor" aria-label="JavaScript code editor">
                        <div className="candidate-editor-bar">
                            <h2>
                                <svg width="20" height="22" viewBox="0 0 20 22" fill="none" aria-hidden="true">
                                    <path d="M3 1h9l5 5v15H3V1Z M12 1v6h5 M6 11h8 M6 15h6" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
                                </svg>
                                solution.js
                            </h2>
                            <span className="candidate-language">JavaScript</span>
                        </div>
                        <div id="candidate-editor" className="candidate-monaco" tabIndex={-1}>
                            <Editor
                                height="100%"
                                defaultLanguage="javascript"
                                defaultValue="// Write your solution here\n\n"
                                beforeMount={monaco => monaco.editor.defineTheme('codelock-candidate', {
                                    base: 'vs-dark',
                                    inherit: true,
                                    rules: [],
                                    colors: {
                                        'editor.background': '#061426',
                                        'editorLineNumber.foreground': '#8d9fbb',
                                        'editor.lineHighlightBackground': '#0a1d34',
                                        'editorCursor.foreground': '#00d9ff',
                                    },
                                })}
                                theme="codelock-candidate"
                                onMount={handleEditorMount}
                                options={{
                                    fontSize: 16,
                                    fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
                                    minimap: { enabled: false },
                                    lineNumbers: 'on',
                                    automaticLayout: true,
                                    smoothScrolling: true,
                                    cursorBlinking: 'smooth',
                                    padding: { top: 16, bottom: 16 },
                                }}
                            />
                        </div>
                    </section>

                    <section className="candidate-panel candidate-output" aria-label="Console and interview problem">
                        <div className="candidate-output-tabs" aria-label="Workspace information">
                            <button id="candidate-console-button" aria-pressed={showConsole} aria-controls="candidate-console" onClick={() => setShowConsole(true)}>
                                <span aria-hidden="true">›_</span> Console
                            </button>
                            <button id="candidate-problem-button" aria-pressed={!showConsole} aria-controls="candidate-problem" onClick={() => setShowConsole(false)}>
                                <span aria-hidden="true">▤</span> Problem
                            </button>
                        </div>
                        <div id="candidate-console" hidden={!showConsole} className="candidate-output-body" aria-labelledby="candidate-console-button">
                            <pre aria-live="polite">{output || 'Runtime output will appear here…'}</pre>
                        </div>
                        <div id="candidate-problem" hidden={showConsole} className="candidate-output-body candidate-problem" aria-labelledby="candidate-problem-button">
                            <p>{(problemState.problem?.problemStatement ?? session?.problemStatement) || 'Your interviewer will provide the question during the interview.'}</p>
                            {problemState.error && <p role="status">{problemState.error}</p>}
                        </div>
                    </section>
                </div>
            </main>

            {/* Focus / Tab Return Warning Toast */}
            {focusWarning && (
                <div role="status" className="absolute top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-amber/20 border border-amber/40 text-amber text-xs font-semibold shadow-xl backdrop-blur-md animate-bounce flex items-center gap-2">
                    <span>⚠️</span>
                    <span>{focusWarning}</span>
                </div>
            )}

            {/* Submit Code Status Toast */}
            {submitNotification && (
                <div role="status" className={`absolute top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl border text-xs font-semibold shadow-xl backdrop-blur-md flex items-center gap-2 animate-fade-in ${
                    submitNotification.type === 'success'
                        ? 'bg-mint/20 border-mint/40 text-mint shadow-[0_0_20px_rgba(76,229,232,0.2)]'
                        : 'bg-red-500/20 border-red-500/40 text-red-300'
                }`}>
                    <span>{submitNotification.type === 'success' ? '✓' : '⚠️'}</span>
                    <span>{submitNotification.message}</span>
                </div>
            )}

            {/* Fullscreen Pause Overlay Modal */}
            {session?.status === 'ACTIVE' && !isFullscreenLocked && (
                <div className="fixed inset-0 z-50 bg-[#020610]/95 backdrop-blur-lg flex items-center justify-center p-4">
                    <div className="glass rounded-[24px] p-8 max-w-md w-full text-center border border-amber/40 shadow-[0_0_50px_rgba(245,158,11,0.2)]">
                        <div className="w-14 h-14 rounded-2xl bg-amber/15 border border-amber/30 text-amber grid place-items-center mx-auto mb-4 text-2xl">
                            🔒
                        </div>
                        <div className="text-amber text-[11px] font-bold uppercase tracking-widest mb-1.5">Interview Paused</div>
                        <h2 className="font-display font-bold text-xl text-white mb-2">Fullscreen Mode Required</h2>
                        <p className="text-white/70 text-xs leading-relaxed mb-6">
                            CodeLock requires fullscreen mode during the interview session. Please return to fullscreen to resume writing your solution.
                        </p>
                        <button
                            onClick={requestFullscreenMode}
                            className="button-primary w-full py-2.5 text-xs font-semibold shadow-[0_0_20px_rgba(76,229,232,0.3)]"
                        >
                            Re-enter Fullscreen ↗
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
