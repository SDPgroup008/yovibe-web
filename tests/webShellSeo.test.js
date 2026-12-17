const fs = require('fs');
const path = require('path');
const vm = require('vm');

describe('web shell SEO source', () => {
  const root = path.join(__dirname, '..');
  const patcher = fs.readFileSync(path.join(root, 'scripts/patch-web-shell-seo.js'), 'utf8');
  const entry = fs.readFileSync(path.join(root, 'index.web.js'), 'utf8');

  test('publishes the concise homepage title and complete marketing copy in the raw production shell', () => {
    const indexPath = path.join(root, 'dist/index.html');
    const files = new Map([[indexPath, '<html><head><title>Expo</title></head><body><div id="root"></div><noscript>Enable JavaScript</noscript></body></html>']]);
    vm.runInNewContext(patcher, {
      __dirname: path.join(root, 'scripts'),
      process: { env: { SITE_URL: 'https://yovibe.net', APP_ENV: 'production' } },
      require: (name) => name === 'fs' ? {
        existsSync: (filename) => files.has(filename) || filename === path.join(root, 'assets/og-image.png'),
        readFileSync: (filename) => files.get(filename),
        writeFileSync: (filename, value) => files.set(filename, value),
        mkdirSync: () => {},
        copyFileSync: () => {},
      } : require(name),
    });
    const html = files.get(indexPath).replace(/&amp;/g, '&');
    const title = 'YoVibe: Events & Smart Ticketing';
    const description = 'Browse and buy tickets for upcoming events, concerts, live music, trips & tours and many more. YoVibe - Easy & Smart Ticketing';
    expect(html).toContain(`<title>${title}</title>`);
    for (const attribute of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
      expect(html).toContain(`${attribute} content="${description}"`);
    }
    expect(html).toContain(`<p style="margin:0 0 12px;">${description}</p>`);
    expect(html.match(/<meta name="description"/g)).toHaveLength(1);
    expect(html).toContain('content="index, follow"');
  });

  test('defines one raw Organization and WebSite graph with approved contacts', () => {
    expect(patcher).toContain('yovibe-site-jsonld');
    expect(patcher).toContain('Remove a previous site graph');
    expect(patcher).toContain("'@type': 'Organization'");
    expect(patcher).toContain("'@type': 'WebSite'");
    expect(patcher).toContain('info@yovibe.net');
    expect(patcher).toContain('+256764336256');
    expect(patcher).toContain('/assets/icon.png');
    expect(patcher).toContain('/assets/og-image.png');
    expect(patcher).toContain('copyFileSync(sourceOgImagePath, publishedOgImagePath)');
    expect(patcher).toContain('og:image:secure_url');
  });

  test('provides all public fallback links and no longer injects duplicate global metadata', () => {
    for (const route of ['/events', '/venues', '/calendar', '/map', '/about']) {
      expect(patcher).toContain(route);
    }
    expect(patcher).not.toContain('${siteUrl}/contact');
    expect(entry).not.toContain('SEO META TAGS INJECTION');
    expect(entry).not.toContain("document.title = 'YoVibe | Buy Tickets, Discover Events & Venues in Uganda'");
  });

  test('balances standalone Home Screen header and tab content around the real safe area', () => {
    const navigation = fs.readFileSync(path.join(root, 'src/components/Navigation.tsx'), 'utf8');
    expect(patcher).toContain('display-mode: standalone');
    expect(patcher).toContain('navigator.standalone === true');
    expect(patcher).toContain('yovibe-standalone .yovibe-mobile-header');
    expect(patcher).toContain('height: calc(44px + env(safe-area-inset-top, 0px)) !important');
    expect(patcher).toContain('padding-top: calc(env(safe-area-inset-top, 0px) + 2px) !important');
    expect(patcher).toContain('padding-bottom: 2px !important');
    expect(patcher).not.toContain('yovibe-standalone .yovibe-back-button');
    expect(patcher).toContain('html:not(.yovibe-standalone) .yovibe-bottom-tab-bar');
    expect(navigation).toContain('compactStandalone ? STANDALONE_TAB_BAR_HEIGHT : componentSizes.tabBarHeight');
    expect(navigation).toContain('yovibe-mobile-content');
    expect(navigation).toContain('yovibe-header-brand');
    expect(navigation).toContain('yovibe-back-button');
    expect(navigation).toContain('<BackButton style={styles.standaloneBackButton} />');
    expect(navigation).toContain('standaloneHeaderRow');
    expect(navigation).toContain('yovibe-bottom-tab-item');
  });
});
