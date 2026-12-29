import { createRoot } from 'react-dom/client';

import '../popup/theme.css';
import './panel.css';
import { waitForHost } from './host-connection';
import { Panel } from './panel';

const root = document.getElementById('root');

if (root) {
  // Any site can embed this page. It stays empty until our own content script confirms it.
  waitForHost((port, frame) => {
    createRoot(root).render(<Panel port={port} initialFrame={frame} />);
  });
}
