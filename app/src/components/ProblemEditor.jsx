import { useState } from 'react';
import axios from 'axios';

export function ProblemEditor({ problem, active, sessionCode, token, onSaved, onConflict }) {
    const [draft, setDraft] = useState(null);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const save = async () => {
        setSaving(true); setError(''); setNotice('');
        try {
            const { data } = await axios.put(`${import.meta.env.VITE_API_URL || '/api'}/sessions/${sessionCode}/problem`, draft,
                { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
            onSaved(data);
            setDraft(null);
            setNotice('Problem saved.');
        } catch (failure) {
            if (failure.response?.status === 409) {
                onConflict();
                setError('Session changed. Your draft is preserved. Cancel to review the latest statement before editing again.');
            } else setError(failure.response?.data?.error || 'Could not save. Your draft is preserved; try again.');
        } finally { setSaving(false); }
    };
    return <div className="interviewer-problem-editor">
        {draft !== null && active ? <>
            <label htmlFor="problem-draft">Problem statement</label>
            <textarea id="problem-draft" maxLength={10000} value={draft.problemStatement} disabled={saving}
                onChange={event => setDraft({ ...draft, problemStatement: event.target.value })} />
            <div className="problem-actions">
                <button type="button" className="candidate-button" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
                <button type="button" className="candidate-button" disabled={saving} onClick={() => { setDraft(null); setError(''); }}>Cancel</button>
            </div>
        </> : <>
            {active && problem && <button type="button" className="candidate-button" onClick={() => {
                setDraft({ problemStatement: problem.problemStatement, revision: problem.revision }); setNotice(''); setError('');
            }}>Edit</button>}
            <p>{problem?.problemStatement || 'No problem statement provided for this session.'}</p>
        </>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
    </div>;
}
