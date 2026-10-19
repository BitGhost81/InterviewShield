import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ref, onValue } from 'firebase/database';
import { useFirebaseSession } from './hooks/useFirebaseSession';
import { mergeAlertHistory } from './firebase/reliability';
import axios from 'axios';
import Editor from '@monaco-editor/react';
import { useRealtimeSession } from './hooks/useRealtimeSession';
import { MESSAGE_TYPES } from './realtime/messages';
import { createReportRefresh } from './realtime/reportRefresh';
import { useWebRTCCall } from './hooks/useWebRTCCall';
import { ConnectionStatus } from './components/ConnectionStatus';
import { VideoCallPanel } from './components/VideoCallPanel';
import { CopilotDrawer } from './components/CopilotDrawer';
import './candidate-workspace.css';
import './interviewer-workspace.css';
import { useSessionProblem } from './hooks/useSessionProblem';
import { ProblemEditor } from './components/ProblemEditor';
import { ResizableWorkspace } from './components/ResizableWorkspace';

const API = import.meta.env.VITE_API_URL || '/api';

function applyMonacoChanges(content, changes) {
    if (!Array.isArray(changes) || changes.length === 0) {
        return content;
    }

    const orderedChanges = [...changes].sort((left, right) => {
        const leftOffset = typeof left.rangeOffset === 'number' ? left.rangeOffset : 0;
        const rightOffset = typeof right.rangeOffset === 'number' ? right.rangeOffset : 0;
        return rightOffset - leftOffset;
    });

    return orderedChanges.reduce((nextContent, change) => {
        const offset = typeof change.rangeOffset === 'number' ? change.rangeOffset : 0;
        const length = typeof change.rangeLength === 'number' ? change.rangeLength : 0;
        return `${nextContent.slice(0, offset)}${change.text || ''}${nextContent.slice(offset + length)}`;
    }, content);
}

export default function MonitorPage() {
    const { sessionCode } = useParams();
    const navigate = useNavigate();
    const [alerts, setAlerts] = useState({});
    const [report, setReport] = useState(null);
    const [session, setSession] = useState(null);
    const [selectedCandidate, setSelectedCandidate] = useState(null);
    const [candidateNames, setCandidateNames] = useState({});
    const [endingSession, setEndingSession] = useState(false);
    const [reportOpen, setReportOpen] = useState(false);
    const [secondaryPanel, setSecondaryPanel] = useState('submitted');
    const reportDialogRef = React.useRef(null);
    const monacoRef = React.useRef(null);
    const layoutMonaco = React.useCallback(() => monacoRef.current?.layout(), []);
    const [aiReportData, setAiReportData] = useState(null);
    const [aiRefreshNonce, setAiRefreshNonce] = useState(0);
    const [retryingAi, setRetryingAi] = useState(false);
    const [operationError, setOperationError] = useState('');
    const audioUploadedRef = React.useRef(false);
    const reportRefreshRef = React.useRef(null);
    const token = localStorage.getItem('token');
    const problemState = useSessionProblem(sessionCode, token, Boolean(session));
    const userRole = localStorage.getItem('userRole');
    const headers = React.useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
    const [liveCode, setLiveCode] = useState(null);
    const [candidateCode, setCandidateCode] = useState('');
    const [candidatePhoto, setCandidatePhoto] = useState('');
    const firebase = useFirebaseSession(session ? sessionCode : null, token);
    const firebaseDatabase = firebase.connection?.database;
    const [firebaseWarning, setFirebaseWarning] = useState('');

    useEffect(() => {
        if (!sessionCode || !token) return;
        axios.get(`${API}/sessions/${sessionCode}/readiness`, { headers })
            .then(res => {
                if (res.data?.candidatePhoto) {
                    setCandidatePhoto(res.data.candidatePhoto);
                }
            })
            .catch(() => {});
    }, [sessionCode, token, headers]);

    useEffect(() => {
        if (!sessionCode || !token) return;
        let isSubscribed = true;
        let interval = null;

        const TERMINAL_STATUSES = ['COMPLETED', 'FAILED'];

        const fetchAiReport = async () => {
            try {
                const res = await axios.get(`${API}/sessions/${sessionCode}/ai-report`, { headers });
                if (isSubscribed) {
                    setAiReportData(res.data);
                    // Stop polling once we reach a terminal AI status
                    if (TERMINAL_STATUSES.includes(res.data?.aiStatus) || res.data?.processingState === 'UNAVAILABLE') {
                        clearInterval(interval);
                    }
                }
            } catch {
                console.warn('Failed to fetch AI report.');
            }
        };

        fetchAiReport();
        interval = setInterval(fetchAiReport, 5000);
        return () => {
            isSubscribed = false;
            clearInterval(interval);
        };
    }, [sessionCode, token, headers, aiRefreshNonce]);

    const parsedAiReport = React.useMemo(() => {
        if (!aiReportData?.aiReportJson) return null;
        try {
            return typeof aiReportData.aiReportJson === 'string'
                ? JSON.parse(aiReportData.aiReportJson)
                : aiReportData.aiReportJson;
        } catch {
            return null;
        }
    }, [aiReportData]);
    const candidateCodeRef = React.useRef('');
    const codeVersionRef = React.useRef(0);
    const webRtcSignalRef = React.useRef(null);
    const activeRealtimeSessionCode = session?.status === 'ACTIVE' ? sessionCode : null;

    const { status: realtimeStatus, presence, send: sendRealtime } = useRealtimeSession({
        sessionCode: activeRealtimeSessionCode,
        role: 'interviewer',
        token,
        onMessage: (message) => {
            if ([MESSAGE_TYPES.PROBLEM_UPDATED, MESSAGE_TYPES.PRESENCE].includes(message.type)) problemState.refresh();
            if (message.type === MESSAGE_TYPES.ACTIVITY_SAVED || message.type === MESSAGE_TYPES.PRESENCE) reportRefreshRef.current?.trigger();
            if (message.type === MESSAGE_TYPES.ERROR && message.payload?.code === 'session_ended') {
                setSession((prev) => ({ ...(prev || {}), status: 'ENDED' }));
                return;
            }

            if (message.type === MESSAGE_TYPES.PRESENCE && message.payload?.candidateConnected) {
                sendRealtime(MESSAGE_TYPES.CODE_RESYNC, {
                    reason: 'interviewer_joined',
                    currentVersion: codeVersionRef.current,
                });
            }

            if (message.type === MESSAGE_TYPES.CODE_SNAPSHOT) {
                const content = message.payload?.content || '';
                const version = Number(message.payload?.version || 0);
                candidateCodeRef.current = content;
                setCandidateCode(content);
                codeVersionRef.current = version;
            }

            if (message.type === MESSAGE_TYPES.CODE_DELTA) {
                const previousVersion = Number(message.payload?.previousVersion);
                const version = Number(message.payload?.version);
                const changes = message.payload?.changes || [];

                if (previousVersion !== codeVersionRef.current) {
                    sendRealtime(MESSAGE_TYPES.CODE_RESYNC, {
                        reason: 'version_mismatch',
                        currentVersion: codeVersionRef.current,
                    });
                    return;
                }

                const nextContent = applyMonacoChanges(candidateCodeRef.current, changes);
                candidateCodeRef.current = nextContent;
                setCandidateCode(nextContent);
                codeVersionRef.current = version;
            }

            if (message.type === MESSAGE_TYPES.FULLSCREEN_EXIT) {
                const candidateId = String(message.payload?.candidateId || message.senderId || 'candidate');
                setAlerts((previous) => ({
                    ...previous,
                    [candidateId]: {
                        ...previous[candidateId],
                        fullscreenExited: true,
                        lastAlert: message.payload?.occurredAt || new Date().toISOString(),
                    },
                }));
            }

            if (message.type === MESSAGE_TYPES.FULLSCREEN_RESTORE) {
                const candidateId = String(message.payload?.candidateId || message.senderId || 'candidate');
                setAlerts((previous) => ({
                    ...previous,
                    [candidateId]: { ...previous[candidateId], fullscreenExited: false, lastReturn: message.payload?.occurredAt },
                }));
            }

            if (message.type === MESSAGE_TYPES.FOCUS_LOST) {
                const candidateId = String(message.payload?.candidateId || message.senderId || 'candidate');
                setAlerts((previous) => ({
                    ...previous,
                    [candidateId]: {
                        ...previous[candidateId],
                        tabSwitches: Math.max(previous[candidateId]?.tabSwitches || 0, Number(message.payload?.count) || 0),
                        currentlyAway: true,
                        lastAlert: message.payload?.occurredAt || new Date().toISOString(),
                    },
                }));
            }

            if (message.type === MESSAGE_TYPES.FOCUS_RETURN) {
                const candidateId = String(message.payload?.candidateId || message.senderId || 'candidate');
                setAlerts((previous) => ({
                    ...previous,
                    [candidateId]: { ...previous[candidateId], currentlyAway: false, lastReturn: message.payload?.occurredAt },
                }));
            }

            if ([MESSAGE_TYPES.WEBRTC_OFFER, MESSAGE_TYPES.WEBRTC_ANSWER, MESSAGE_TYPES.WEBRTC_ICE_CANDIDATE].includes(message.type)) {
                webRtcSignalRef.current?.(message);
            }
        },
    });

    const call = useWebRTCCall({
        isInitiator: false,
        peerConnected: Boolean(presence?.candidateConnected),
        sendSignal: sendRealtime,
    });
    const { stopRecording } = call;

    useEffect(() => {
        webRtcSignalRef.current = call.handleSignal;
    }, [call.handleSignal]);

    useEffect(() => {
        if (!token) {
            navigate('/login');
            return;
        }
        if (userRole !== 'INTERVIEWER') {
            navigate('/dashboard', { replace: true });
            return;
        }
        axios.get(`${API}/sessions/${sessionCode}`, { headers })
            .then((res) => {
                setSession(res.data);
                if (res.data.candidateId) {
                    setAlerts(previous => ({ ...previous, [res.data.candidateId]: previous[res.data.candidateId] || { tabSwitches: 0 } }));
                    if (res.data.status !== 'ACTIVE') setSelectedCandidate(String(res.data.candidateId));
                }
            })
            .catch((err) => {
                if (err.response?.status === 403) {
                    alert('You do not have permission to monitor this session.');
                    navigate('/dashboard', { replace: true });
                } else {
                    setSession(null);
                }
            });
    }, [sessionCode, token, userRole, headers, navigate]);

    const endSession = async () => {
        if (!window.confirm(`End session ${sessionCode}? Candidates will no longer be able to join this interview.`)) {
            return;
        }

        setEndingSession(true);
        try {
            setOperationError('');
            if (!audioUploadedRef.current) {
                let audioBlob;
                try { audioBlob = await stopRecording(); }
                catch {
                    if (!window.confirm('Recording could not finalize. End without saved audio? AI transcription will be unavailable.')) return;
                }
                if (audioBlob?.size > 18 * 1024 * 1024) {
                    if (!window.confirm('Recording exceeds the 18 MiB limit. End without AI transcription?')) return;
                    audioBlob = null;
                }
                if (audioBlob?.size > 0) {
                    const formData = new FormData();
                    formData.append('audio', audioBlob, 'interview_recording.webm');
                    try {
                        await axios.post(`${API}/sessions/${sessionCode}/process-audio`, formData, { headers });
                        audioUploadedRef.current = true;
                    } catch {
                        const saved = await axios.get(`${API}/sessions/${sessionCode}/ai-report`, { headers });
                        if (!saved.data.audioAvailable && saved.data.aiStatus !== 'COMPLETED') {
                            throw new Error('Recording was not saved. Keep this page open and retry End Session. Maximum audio size is 18 MiB.');
                        }
                        audioUploadedRef.current = true;
                    }
                }
            }
            const res = await axios.post(`${API}/sessions/${sessionCode}/end`, {}, { headers });
            const candidateForReport = presence?.candidateId || session?.candidateId;
            if (candidateForReport) setSelectedCandidate(String(candidateForReport));
            setAiRefreshNonce(value => value + 1);
            reportRefreshRef.current?.trigger();

            // Step 4: Kick candidate via WebSocket signal
            sendRealtime(MESSAGE_TYPES.LEAVE_SESSION, { reason: 'session_ended' });
            setSession((prev) => ({ ...(prev || {}), status: res.data?.status || 'ENDED' }));
        } catch (err) {
            // Restore button state so interviewer can try again
            setOperationError(err.response?.data?.error || err.message || 'Failed to end session. Please try again.');
        } finally {
            setEndingSession(false);
        }
    };

    // Persistent history must never replace transient WebSocket away/fullscreen flags.
    useEffect(() => {
        if (!firebaseDatabase) return;
        let active = true;
        const alertsRef = ref(firebaseDatabase, `alerts/${sessionCode}`);
        const unsub = onValue(alertsRef, (snapshot) => {
            const data = snapshot.val();
            if (active && data) {
                setAlerts(previous => mergeAlertHistory(previous, data));
                reportRefreshRef.current?.trigger();
            }
        }, () => { if (active) setFirebaseWarning('Firebase alert history unavailable.'); });
        return () => { active = false; unsub(); };
    }, [sessionCode, firebaseDatabase]);

    useEffect(() => {
        if (!liveCode || realtimeStatus === 'connected' || !firebaseDatabase) return;
        let active = true;
        const codeRef = ref(firebaseDatabase, `documents/${sessionCode}`);
        const unsub = onValue(codeRef, (snapshot) => {
            const data = snapshot.val();
            if (active && data) {
                const content = data.content || '';
                candidateCodeRef.current = content;
                setCandidateCode(content);
            }
        }, () => { if (active) setFirebaseWarning('Firebase code fallback unavailable.'); });
        return () => { active = false; unsub(); };
    }, [liveCode, sessionCode, realtimeStatus, firebaseDatabase]);

    const loadReport = (candidateId) => {
        if (String(candidateId) === String(selectedCandidate)) reportRefreshRef.current?.trigger();
        else { setReport(null); setSelectedCandidate(String(candidateId)); }
    };

    useEffect(() => {
        if (!selectedCandidate || !token) return;
        const controller = new AbortController();
        const refresh = createReportRefresh(async () => {
            const { data } = await axios.get(`${API}/logs/${sessionCode}/${selectedCandidate}`, { headers, signal: controller.signal });
            if (controller.signal.aborted) return;
            setReport(data);
            if (data.candidateName) setCandidateNames(previous => ({ ...previous, [selectedCandidate]: data.candidateName }));
        }, () => setOperationError('Integrity report could not refresh. Reconnect to try again.'));
        reportRefreshRef.current = refresh;
        refresh.trigger();
        return () => { controller.abort(); refresh.close(); if (reportRefreshRef.current === refresh) reportRefreshRef.current = null; };
    }, [sessionCode, selectedCandidate, token, headers]);

    const retryAi = async () => {
        setRetryingAi(true); setOperationError('');
        try {
            await axios.post(`${API}/sessions/${sessionCode}/retry-audio`, {}, { headers });
            setAiReportData(previous => ({ ...previous, aiStatus: 'PROCESSING', retryAvailable: false, processingState: 'PROCESSING' }));
        } catch (error) {
            setOperationError(error.response?.data?.error || 'AI processing could not start. Try again later.');
        } finally { setRetryingAi(false); setAiRefreshNonce(value => value + 1); }
    };

    const getRiskColor = (score) => {
        if (score >= 60) return 'text-red-400';
        if (score >= 30) return 'text-yellow-400';
        return 'text-green-400';
    };

    const getRiskLabel = (score) => {
        if (score >= 60) return 'HIGH RISK';
        if (score >= 30) return 'MEDIUM RISK';
        return 'LOW RISK';
    };

    const candidateConnected = Boolean(presence?.candidateConnected);
    const activeCandidateId = candidateConnected ? String(presence?.candidateId || '') : '';
    const activeCandidateStats = activeCandidateId ? alerts[activeCandidateId] : null;
    const historicalAlertEntries = Object.entries(alerts).filter(([candidateId]) => candidateId !== activeCandidateId);

    useEffect(() => {
        if (!token) return;
        const candidateIdsToFetch = [
            activeCandidateId,
            ...historicalAlertEntries.map(([id]) => id),
        ].filter((id) => id && !candidateNames[id]);

        if (candidateIdsToFetch.length === 0) return;

        candidateIdsToFetch.forEach(async (id) => {
            try {
                const res = await axios.get(`${API}/logs/${sessionCode}/${id}`, { headers });
                if (res.data?.candidateName) {
                    setCandidateNames((prev) => ({
                        ...prev,
                        [String(id)]: res.data.candidateName,
                    }));
                }
            } catch {
                // Graceful fallback to Candidate #id
            }
        });
    }, [sessionCode, token, headers, activeCandidateId, historicalAlertEntries, candidateNames]);

    const getCandidateDisplayName = (candidateId) => {
        if (!candidateId) return 'Candidate';
        const idStr = String(candidateId);
        if (candidateNames[idStr]) return candidateNames[idStr];
        if (report && String(report.candidateId) === idStr && report.candidateName) {
            return report.candidateName;
        }
        return `Candidate #${idStr}`;
    };

    const getCandidateInitial = (candidateId) => {
        if (!candidateId) return 'C';
        const idStr = String(candidateId);
        const name = candidateNames[idStr] || (report && String(report.candidateId) === idStr && report.candidateName);
        if (name && typeof name === 'string' && name.trim().length > 0) {
            return name.trim().charAt(0).toUpperCase();
        }
        return `C#${idStr}`;
    };

    const workspaceCandidateId = selectedCandidate || activeCandidateId || session?.candidateId || historicalAlertEntries[0]?.[0];
    const workspaceCandidateName = workspaceCandidateId ? getCandidateDisplayName(workspaceCandidateId) : 'Awaiting candidate';
    const workspaceStats = alerts[String(workspaceCandidateId)] || activeCandidateStats;
    const submittedCode = report?.logs?.findLast(log => log.eventType === 'CODE_SUBMIT')?.eventData;

    // The persistent workspace exposes the existing mirror/report without a
    // preliminary "View" click. Existing subscriptions still own all updates.
    useEffect(() => {
        if (!workspaceCandidateId) return;
        setLiveCode(String(workspaceCandidateId));
        setSelectedCandidate(String(workspaceCandidateId));
    }, [workspaceCandidateId]);

    useEffect(() => {
        if (session?.status && session.status !== 'ACTIVE' && workspaceCandidateId) setReportOpen(true);
    }, [session?.status, workspaceCandidateId]);

    useEffect(() => {
        const dialog = reportDialogRef.current;
        if (reportOpen && dialog && !dialog.open) dialog.showModal();
        else if (!reportOpen && dialog?.open) dialog.close();
    }, [reportOpen]);

    if (!token || userRole !== 'INTERVIEWER') {
        return null;
    }

    return (
        <div className="candidate-workspace interviewer-workspace">
            <a className="candidate-skip" href="#interviewer-editor">Skip to live code</a>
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
                <div className="candidate-session-pill"><span>Session:</span><strong title={session?.title}>{session?.title || sessionCode}</strong></div>
                <div className="candidate-connection" aria-label="Relay and participant connection status">
                    <ConnectionStatus realtimeStatus={realtimeStatus} presence={presence} />
                </div>
                <span className="candidate-role">Interviewer workspace</span>
                <div className="candidate-actions">
                    {session?.status === 'ACTIVE' && (
                        <button onClick={endSession} disabled={endingSession} className="candidate-button interviewer-end">
                            {endingSession ? 'Ending...' : 'End Session'}
                        </button>
                    )}
                    <button type="button" onClick={() => navigate('/dashboard')} className="candidate-button">← Dashboard</button>
                </div>
            </header>
            {(firebase.error || firebaseWarning) && <div role="status" className="candidate-warning">{firebase.error || firebaseWarning}</div>}
            {(operationError || call.recordingError) && <div role="alert" className="candidate-warning">{operationError || call.recordingError}</div>}

            <main className="interviewer-layout">
                <aside className="candidate-sidebar interviewer-sidebar" aria-label="Session, video and candidate">
                    <VideoCallPanel {...call} variant="candidate" remoteLabel="Candidate" />
                    <section className="candidate-panel candidate-details interviewer-candidate" aria-labelledby="interviewer-candidate-title">
                        <h2 id="interviewer-candidate-title">
                            {candidatePhoto ? <img width="32" height="32" src={`data:image/jpeg;base64,${candidatePhoto}`} alt="Candidate reference photo" /> : <span className="interviewer-avatar">{getCandidateInitial(workspaceCandidateId)}</span>}
                            Candidate Info
                        </h2>
                        <dl>
                            <div><dt>Name</dt><dd>{workspaceCandidateName}</dd></div>
                            <div><dt>Presence</dt><dd>{candidateConnected ? 'Connected' : session?.status === 'ACTIVE' ? 'Offline / awaiting join' : 'Session ended'}</dd></div>
                            <div><dt>Session Code</dt><dd>{sessionCode}</dd></div>
                        </dl>

                    </section>
                </aside>

                <ResizableWorkspace onResize={layoutMonaco}>
                    <section className="candidate-panel candidate-editor" aria-label="Read-only live candidate code">
                        <div className="candidate-editor-bar">
                            <h2><span aria-hidden="true">▤</span> solution.js</h2>
                            <span className="candidate-language">JavaScript · Read only</span>
                        </div>
                        <div id="interviewer-editor" className="candidate-monaco" tabIndex={-1}>
                            <Editor
                                onMount={editor => { monacoRef.current = editor; editor.layout(); }}
                                height="100%"
                                language="javascript"
                                value={candidateCode}
                                beforeMount={monaco => monaco.editor.defineTheme('codelock-monitor', {
                                    base: 'vs-dark', inherit: true, rules: [],
                                    colors: { 'editor.background': '#061426', 'editorLineNumber.foreground': '#8d9fbb', 'editor.lineHighlightBackground': '#0a1d34' },
                                })}
                                theme="codelock-monitor"
                                options={{
                                    readOnly: true,
                                    fontSize: 16,
                                    fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
                                    minimap: { enabled: false },
                                    lineNumbers: 'on',
                                    automaticLayout: true,
                                    padding: { top: 16, bottom: 16 },
                                }}
                            />
                        </div>
                        {!candidateCode && <div className="interviewer-code-status">Waiting for candidate code{session?.status !== 'ACTIVE' ? ' or saved fallback' : ''}…</div>}
                    </section>
                    <section id="interviewer-bottom-panel" className="candidate-panel candidate-output" aria-label="Submitted code and problem statement">
                        <div className="candidate-output-tabs">
                            <button id="interviewer-submitted-button" aria-pressed={secondaryPanel === 'submitted'} aria-controls="interviewer-submitted" onClick={() => setSecondaryPanel('submitted')}>Submitted Code</button>
                            <button id="interviewer-problem-button" aria-pressed={secondaryPanel === 'problem'} aria-controls="interviewer-problem" onClick={() => setSecondaryPanel('problem')}>Problem</button>
                        </div>
                        <div id="interviewer-submitted" className="candidate-output-body" hidden={secondaryPanel !== 'submitted'} aria-labelledby="interviewer-submitted-button">
                            <pre>{submittedCode ?? (workspaceCandidateId && !report ? 'Loading submitted code…' : 'Candidate has not submitted code yet.')}</pre>
                        </div>
                        <div id="interviewer-problem" className="candidate-output-body candidate-problem" hidden={secondaryPanel !== 'problem'} aria-labelledby="interviewer-problem-button">
                            <ProblemEditor problem={problemState.problem} active={session?.status === 'ACTIVE'} sessionCode={sessionCode} token={token}
                                onSaved={value => { problemState.accept(value); sendRealtime(MESSAGE_TYPES.PROBLEM_UPDATED, {}); }} onConflict={problemState.refresh} />
                            {problemState.error && <p role="status">{problemState.error}</p>}
                        </div>
                    </section>
                </ResizableWorkspace>

                <aside className="interviewer-insights" aria-label="AI Copilot and integrity monitoring">
                    <section className="candidate-panel interviewer-chat" aria-label="AI Copilot conversation">
                        <CopilotDrawer isOpen embedded session={session} sessionCode={sessionCode} activeCandidateName={workspaceCandidateName} />
                    </section>
                    <section className="candidate-panel interviewer-integrity" aria-labelledby="interviewer-integrity-title">
                        <h2 id="interviewer-integrity-title"><span aria-hidden="true">◇</span> Integrity Monitoring</h2>
                        <div className="interviewer-integrity-body">
                            <div className="interviewer-risk">
                                <div className={`interviewer-risk-score ${Number.isFinite(report?.riskScore) ? getRiskColor(report.riskScore) : ''}`}>
                                    <strong>{Number.isFinite(report?.riskScore) ? report.riskScore : '—'}</strong>
                                </div>
                                <div><span className="candidate-eyebrow">Overall Risk Score</span><strong className={Number.isFinite(report?.riskScore) ? getRiskColor(report.riskScore) : ''}>{Number.isFinite(report?.riskScore) ? getRiskLabel(report.riskScore) : 'Awaiting report'}</strong></div>
                            </div>
                            <button type="button" disabled={!workspaceCandidateId} className="candidate-button interviewer-report-button" onClick={() => { loadReport(workspaceCandidateId); setReportOpen(true); }}>View Full Report ↗</button>
                        </div>
                    </section>
                </aside>
            </main>

            <dialog ref={reportDialogRef} onClose={() => setReportOpen(false)} className="interviewer-report-dialog" aria-label="Full interview report">
                <div className="interviewer-report-toolbar">
                    <span>Interview report · {sessionCode}</span>
                    <button type="button" className="candidate-button" onClick={() => reportDialogRef.current?.close()} aria-label="Close full report">Close ×</button>
                </div>
                {!report && <p role="status" className="p-6">Loading integrity report…</p>}
                {operationError && <p role="alert" className="candidate-warning m-4">{operationError}</p>}

                {/* Full Report Panel */}
                {report && (
                    <section className="glass rounded-[28px] p-6 sm:p-8 border border-white/15 shadow-2xl">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 pb-5 border-b border-white/10">
                            <div>
                                <div className="text-mint text-[11px] font-bold uppercase tracking-widest mb-1">Integrity Summary</div>
                                <h2 className="font-display font-bold text-2xl text-white tracking-tight">
                                    {getCandidateDisplayName(selectedCandidate)} — Full Report
                                </h2>
                            </div>

                            <div>
                                <button
                                    onClick={() => window.print()}
                                    className="button-ghost px-4 py-2 text-xs font-semibold"
                                >
                                    🖨 Print Report
                                </button>
                            </div>
                        </div>

                        {/* Session & Activity Details */}
                        <div className="glass-subtle rounded-2xl p-4 mb-6 border border-white/10 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                            <div>
                                <span className="text-white/40 block mb-1 uppercase tracking-wider text-[10px] font-semibold">Session Details</span>
                                <div className="font-display font-semibold text-white text-sm truncate">{report.sessionTitle || `Session ${sessionCode}`}</div>
                                <div className="text-white/40 font-mono text-[11px] mt-0.5">Code: {sessionCode} · {report.sessionStatus || 'ACTIVE'}</div>
                            </div>
                            <div>
                                <span className="text-white/40 block mb-1 uppercase tracking-wider text-[10px] font-semibold">Candidate</span>
                                <div className="font-display font-semibold text-mint text-sm">{getCandidateDisplayName(selectedCandidate)}</div>
                                <div className="text-white/40 text-[11px] mt-0.5">ID: #{selectedCandidate} · Integrity Verified</div>
                            </div>
                            <div>
                                <span className="text-white/40 block mb-1 uppercase tracking-wider text-[10px] font-semibold">Logged Activity Span</span>
                                <div className="font-display font-semibold text-white text-sm">
                                    {typeof report.durationMinutes === 'number' ? `${report.durationMinutes} min activity span` : 'Activity span'}
                                </div>
                                <div className="text-white/40 text-[11px] mt-0.5">
                                    {report.firstActivityAt ? `Started: ${new Date(report.firstActivityAt).toLocaleTimeString()}` : (report.sessionCreatedAt ? `Created: ${new Date(report.sessionCreatedAt).toLocaleTimeString()}` : 'Live session')}
                                </div>
                            </div>
                        </div>

                        {workspaceStats?.currentlyAway && <p role="status" className="interviewer-integrity-alert">Candidate is away from the interview window.</p>}
                        {workspaceStats?.fullscreenExited && <p role="status" className="interviewer-integrity-alert">Candidate has exited fullscreen.</p>}
                        {workspaceStats?.lastAlert && <p className="interviewer-last-activity">Last activity: {new Date(workspaceStats.lastAlert).toLocaleTimeString()}</p>}

                        {/* Stats Row */}
                        <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-4 gap-3.5 mb-8">
                            <div className="glass-subtle rounded-2xl p-4 text-center border border-white/10">
                                <div className="font-display text-3xl font-bold text-yellow-400">{report.focusLosses || report.tabSwitches || 0}</div>
                                <div className="text-white/50 text-xs mt-1">Focus Losses</div>
                            </div>
                            <div className="glass-subtle rounded-2xl p-4 text-center border border-white/10">
                                <div className="font-display text-3xl font-bold text-amber">{report.fullscreenExits || 0}</div>
                                <div className="text-white/50 text-xs mt-1">Fullscreen Exits</div>
                            </div>
                            <div className="glass-subtle rounded-2xl p-4 text-center border border-white/10">
                                <div className="font-display text-3xl font-bold text-white">{report.totalEvents}</div>
                                <div className="text-white/50 text-xs mt-1">Total Events</div>
                            </div>
                            <div className="glass-subtle rounded-2xl p-4 text-center border border-white/10">
                                <div className={`font-display text-3xl font-bold ${getRiskColor(report.riskScore)}`}>
                                    {report.riskScore}
                                </div>
                                <div className={`text-xs mt-1 font-semibold ${getRiskColor(report.riskScore)}`}>
                                    {getRiskLabel(report.riskScore)}
                                </div>
                            </div>
                        </div>


                        {/* AI Interview Report Section */}
                        <div className="interviewer-ai-report mb-8 p-5 rounded-2xl bg-white/5 border border-white/15">
                            <div className="flex items-center justify-between mb-4">
                                <div className="flex items-center gap-2">
                                    <span className="w-2.5 h-2.5 rounded-full bg-mint shadow-[0_0_8px_#4ce5e8]" />
                                    <h3 className="font-display font-semibold text-white text-sm uppercase tracking-wider">
                                        AI Interview Report
                                    </h3>
                                </div>
                                <span className={`text-xs px-2.5 py-1 rounded-full font-mono font-medium ${
                                    aiReportData?.aiStatus === 'COMPLETED' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' :
                                    aiReportData?.aiStatus === 'PROCESSING' ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30 animate-pulse' :
                                    aiReportData?.aiStatus === 'FAILED' ? 'bg-red-500/20 text-red-300 border border-red-500/30' :
                                    'bg-white/10 text-white/50'
                                }`}>
                                    {aiReportData?.processingState || aiReportData?.aiStatus || 'PENDING'}
                                </span>
                            </div>

                            {aiReportData?.aiStatus === 'PROCESSING' && (
                                <div className="py-6 text-center text-xs text-white/60 space-y-2">
                                    <div className="inline-block w-5 h-5 border-2 border-mint border-t-transparent rounded-full animate-spin mb-2" />
                                    <p>Transcribing audio with Gemini & generating report...</p>
                                </div>
                            )}

                            {aiReportData?.aiStatus === 'FAILED' && (
                                <div className="py-4 px-4 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-300">
                                    {aiReportData?.retryAvailable ? 'AI processing failed. The saved recording is available for retry.' : 'AI processing is unavailable; no retained recording is available.'}
                                </div>
                            )}

                            {aiReportData?.retryAvailable && (
                                <button onClick={retryAi} disabled={retryingAi} className="candidate-button interviewer-retry-button">
                                    {retryingAi ? 'Starting...' : 'Retry AI report'}
                                </button>
                            )}
                            {aiReportData?.processingState === 'UNAVAILABLE' && aiReportData?.aiStatus !== 'FAILED' && (
                                <p className="text-xs text-white/60 mb-3">No retained recording is available for transcription.</p>
                            )}
                            {aiReportData?.aiStatus === 'COMPLETED' && parsedAiReport && (
                                <div className="space-y-4 text-xs leading-relaxed text-white/90">
                                    {parsedAiReport.summary && (
                                        <div>
                                            <h4 className="font-semibold text-mint mb-1">Summary</h4>
                                            <p className="text-white/80">{parsedAiReport.summary}</p>
                                        </div>
                                    )}

                                    {Array.isArray(parsedAiReport.strengths) && parsedAiReport.strengths.length > 0 && (
                                        <div>
                                            <h4 className="font-semibold text-emerald-400 mb-1">Strengths</h4>
                                            <ul className="list-disc list-inside space-y-1 text-white/80">
                                                {parsedAiReport.strengths.map((s, i) => <li key={i}>{s}</li>)}
                                            </ul>
                                        </div>
                                    )}

                                    {Array.isArray(parsedAiReport.areas_for_improvement) && parsedAiReport.areas_for_improvement.length > 0 && (
                                        <div>
                                            <h4 className="font-semibold text-amber mb-1">Areas for Improvement</h4>
                                            <ul className="list-disc list-inside space-y-1 text-white/80">
                                                {parsedAiReport.areas_for_improvement.map((a, i) => <li key={i}>{a}</li>)}
                                            </ul>
                                        </div>
                                    )}

                                    {Array.isArray(parsedAiReport.topics_discussed) && parsedAiReport.topics_discussed.length > 0 && (
                                        <div>
                                            <h4 className="font-semibold text-cyan mb-1">Topics Discussed</h4>
                                            <div className="flex flex-wrap gap-1.5 mt-1">
                                                {parsedAiReport.topics_discussed.map((t, i) => (
                                                    <span key={i} className="px-2 py-0.5 rounded-md bg-white/10 text-white/90 text-[11px]">
                                                        {t}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {parsedAiReport.overall_observations && (
                                        <div>
                                            <h4 className="font-semibold text-white/90 mb-1">Overall Observations</h4>
                                            <p className="text-white/80">{parsedAiReport.overall_observations}</p>
                                        </div>
                                    )}

                                    {aiReportData?.aiTranscript && (
                                        <details className="mt-4 pt-3 border-t border-white/10">
                                            <summary className="cursor-pointer font-semibold text-mint hover:underline text-xs">
                                                View Final Diarized Transcript
                                            </summary>
                                            <pre className="mt-2.5 p-3 rounded-xl bg-black/40 border border-white/10 font-mono text-[11px] whitespace-pre-wrap text-white/80 max-h-60 overflow-y-auto">
                                                {aiReportData.aiTranscript}
                                            </pre>
                                        </details>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Integrity & Focus Event Timeline */}
                        <div className="mb-8">
                            <h3 className="font-display font-semibold text-white text-sm uppercase tracking-wider mb-4">
                                Integrity & Focus Event Timeline
                            </h3>
                            <div className="space-y-2 max-h-56 overflow-y-auto pr-2">
                                {report.logs
                                    .filter(l => ['TAB_SWITCH', 'FULLSCREEN_EXIT', 'FULLSCREEN_RESTORE', 'FOCUS_LOST', 'FOCUS_RETURN'].includes(l.eventType))
                                    .map((log, i) => {
                                        let icon = '⚠️';
                                        let text = 'Interview window lost focus';
                                        let color = 'text-yellow-400';

                                        if (log.eventType === 'FULLSCREEN_EXIT') {
                                            icon = '🔒';
                                            text = 'Fullscreen exited';
                                            color = 'text-amber';
                                        } else if (log.eventType === 'FULLSCREEN_RESTORE') {
                                            icon = '✓';
                                            text = 'Fullscreen restored';
                                            color = 'text-mint';
                                        } else if (log.eventType === 'FOCUS_LOST') {
                                            icon = '⚠️';
                                            text = 'Interview window lost focus';
                                            color = 'text-yellow-400';
                                        } else if (log.eventType === 'FOCUS_RETURN') {
                                            icon = '✓';
                                            text = 'Interview window restored';
                                            color = 'text-mint';
                                        }

                                        return (
                                            <div key={i} className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs">
                                                <div className="flex items-center gap-2 text-white/80">
                                                    <span className={color}>{icon}</span>
                                                    <span className="font-medium">{text}</span>
                                                </div>
                                                <span className="text-cyan font-mono font-medium">
                                                    {log.eventData ? (log.eventData.includes('T') ? new Date(log.eventData).toLocaleTimeString() : log.eventData) : 'Recorded'}
                                                </span>
                                            </div>
                                        );
                                    })}
                                {report.logs.filter(l => ['TAB_SWITCH', 'FULLSCREEN_EXIT', 'FULLSCREEN_RESTORE', 'FOCUS_LOST', 'FOCUS_RETURN'].includes(l.eventType)).length === 0 && (
                                    <div className="text-white/40 text-xs py-2">No integrity or focus events recorded during this session.</div>
                                )}
                            </div>
                        </div>

                        {/* Submitted Code */}
                        <div className="pt-4 border-t border-white/10">
                            <div className="flex items-center justify-between mb-4">
                                <h3 className="font-display font-semibold text-white text-sm uppercase tracking-wider">Submitted Code</h3>
                                <button
                                    onClick={() => {
                                        const submitLog = report.logs.findLast(l => l.eventType === 'CODE_SUBMIT');
                                        if (!submitLog) {
                                            alert('No code submitted yet by this candidate.');
                                            return;
                                        }
                                        const blob = new Blob([submitLog.eventData], { type: 'text/plain' });
                                        const url = URL.createObjectURL(blob);
                                        const a = document.createElement('a');
                                        a.href = url;
                                        const candidateDisplay = getCandidateDisplayName(selectedCandidate);
                                        const safeName = candidateDisplay.toLowerCase().replace(/[^a-z0-9]/g, '_');
                                        a.download = `${safeName}_${sessionCode}.js`;
                                        a.click();
                                        URL.revokeObjectURL(url);
                                    }}
                                    className="button-primary px-4 py-1.5 text-xs font-semibold"
                                >
                                    ⬇ Download Code
                                </button>
                            </div>
                            {report.logs.filter(l => l.eventType === 'CODE_SUBMIT').length > 0 ? (
                                <div className="rounded-xl p-4 bg-[#020610]/80 border border-white/15 font-mono text-xs text-mint overflow-auto max-h-64 leading-relaxed whitespace-pre-wrap">
                                    <pre>{report.logs.findLast(l => l.eventType === 'CODE_SUBMIT')?.eventData}</pre>
                                </div>
                            ) : (
                                <div className="text-white/40 text-xs py-2">Candidate has not submitted code yet.</div>
                            )}
                        </div>
                    </section>
                )}
            </dialog>
        </div>
    );
}
