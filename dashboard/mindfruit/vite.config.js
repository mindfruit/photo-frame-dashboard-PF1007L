// Our Vite config: upstream's vite.config.js (build targets) plus what this fork needs. Run from dashboard/ with
// `vite --config mindfruit/vite.config.js` (the npm scripts do). index.html stays exactly as upstream wrote it; the
// plugin below points it at our code at dev and build time.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vite';
import upstream from '../vite.config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // dashboard/

// index.html -> our entries:
//  - upstream's /js/main.js is replaced by /mindfruit/js/main.js (it imports the upstream modules we still use)
//  - /mindfruit/css/index.css is added after upstream's stylesheets
//  - remote links (Google Fonts) are dropped: the frame makes no remote requests (our fonts are local, fonts.css)
//  - a CSP meta allows images only from this server
// Each step must match, and no remote URL may survive, or the build fails (so an upstream change can't slip by).
function mindfruitHtml() {
  return {
    name: 'mindfruit-html',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const once = (s, a, b) => {
          if (s.split(a).length !== 2) throw new Error('mindfruit-html: expected exactly one ' + a + ' in index.html');
          return s.replace(a, b);
        };
        html = html.replace(/[ \t]*<link[^>]+\/\/fonts\.(googleapis|gstatic)\.com[^>]*>\r?\n?/g, '');
        html = once(html, '<script type="module" src="/js/main.js"></script>', '<script type="module" src="/mindfruit/js/main.js"></script>');
        html = once(html, '</head>', '  <link rel="stylesheet" href="/mindfruit/css/index.css">\n</head>');
        // images only from this server (backstop for the no-remote-requests rule)
        html = once(html, '<head>', '<head>\n  <meta http-equiv="Content-Security-Policy" content="img-src \'self\' data: blob:">');
        const remote = html.match(/\s(?:src|href)=["']?(?:https?:)?\/\/[^"'\s>]+/i);
        if (remote) throw new Error('mindfruit-html: remote URL left in index.html:' + remote[0]);
        return html;
      },
    },
  };
}

export default mergeConfig(upstream, defineConfig({
  root: ROOT,
  plugins: [mindfruitHtml()],
  server: {
    // The data server (mindfruit/server, :3030) answers API, admin and photos; the dev server forwards them.
    proxy: {
      '/api': { target: 'http://localhost:3030', changeOrigin: false, xfwd: true },
      '/admin': { target: 'http://localhost:3030' },
      '/photos': { target: 'http://localhost:3030' },
    },
  },
}));
