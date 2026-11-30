import React, { useState } from 'react';
import './warning-banner.css';

// The parent keys each warning by its current message/count. A new warning gets
// a fresh local dismissal state; the persisted event and count are never changed.
export function DismissibleWarning({ children }) {
    const [dismissed, setDismissed] = useState(false);
    if (dismissed) return null;
    return (
        <div role="status" className="candidate-warning dismissible-warning">
            <span>{children}</span>
            <button type="button" aria-label="Dismiss warning" onClick={() => setDismissed(true)}>×</button>
        </div>
    );
}
