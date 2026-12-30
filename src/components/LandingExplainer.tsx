import React from 'react';
import {
  LANDING_EXPLAINER_MORE,
  LANDING_EXPLAINER_PARAGRAPH,
  LANDING_EXPLAINER_READ_MORE,
} from '../lib/landing-explainer';

/** Same markup as the instant `#landing-explainer` block in `index.html`. */
export const LandingExplainer: React.FC = () => {
  return (
    <div id="landing-explainer" className="landing-explainer">
      <p>{LANDING_EXPLAINER_PARAGRAPH}</p>
      <details>
        <summary>{LANDING_EXPLAINER_READ_MORE}</summary>
        <p>{LANDING_EXPLAINER_MORE}</p>
      </details>
    </div>
  );
};
