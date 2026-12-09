# Wintermute

Wintermute is a plugin for the GitHub Copilot app that plans and runs substantial work as a crew of agent sessions: research, specs, code, investigations and documents. You describe the goal once. It splits the work across child sessions, picks a model for each job, runs independent parts in parallel, and has another session check the work before it counts as done. A dashboard shows progress, cost, stuck work and what needs you.

## Install

```bash
copilot plugin marketplace add ncksol/wintermute
copilot plugin install wintermute@wintermute
```

Then restart the Copilot app, start a new session and pick `wintermute-core` as its agent. The [quick start](plugin/QUICKSTART.md) walks through the first run.

Installed from the ai-tools marketplace? See [Moving from the ai-tools marketplace](plugin/README.md#moving-from-the-ai-tools-marketplace).

## In this repository

- [`plugin/`](plugin/README.md): the plugin, with its agents, skills and swarm dashboard.
- [`evals/`](evals/README.md): the plugin's eval kit.
- `docs/`: design specs and implementation plans for past features.
- The website, described below.

## Website

The one-page site at [ncksol.dev/wintermute](https://ncksol.dev/wintermute/). Plain HTML and CSS, a little JavaScript for the copy buttons and the sample dashboard, and no build step. Its files are at the repository root.

### Files

- `index.html`: the page. Every asset URL is relative, so it works from a domain root or a sub-path such as `/wintermute/`. The exception is the Open Graph and Twitter Card tags, which need absolute URLs and point at `https://ncksol.dev/wintermute/`.
- `assets/site.css`: all styles. Desktop layout above 640px, the mobile layout at 640px and below.
- `assets/site.js`: copy-to-clipboard buttons.
- `assets/dash.css`, `assets/dash.js`: the sample dashboard in `#dashboard`, built as HTML from the plugin's demo data in its dark Cards view. The styles are adapted from the plugin's `ui/styles.css` and scoped under `.wd`. The script ticks the sample clocks (not under reduced motion) and folds the card footers to fit, as `ui/footer.mjs` does.
- `assets/fonts/`: self-hosted IBM Plex Sans and Space Mono (Latin subset, woff2, weights 400, 600 and 700 for Plex and 400 and 700 for Space Mono, from Fontsource 5.3.0), with their SIL Open Font License files.
- `assets/img/logo.svg`, `assets/img/mark.svg`, `favicon.svg`: the mark from the plugin's `docs/images/banner-dark.svg`, with the same coordinates and colours. `logo.svg` keeps the banner's blueprint grid; `favicon.svg` adds a dark plate behind the unchanged mark.
- `assets/img/*.png`: icons rendered from `favicon.svg` (32, 192, 512) and `mark.svg` (180, Apple touch icon).
- `assets/img/og.png`: the social preview image (1200×630, opaque PNG, under 300 KB), rendered from HTML with the same fonts and mark. When you replace it, bump the `?v=` query in the `og:image` and `twitter:image` tags so link-preview caches fetch the new file.
- `site.webmanifest`: name and icons, with relative paths.

The page loads nothing from other hosts.

### Preview

From the repository root:

```bash
python3 -m http.server 8000
```

Then open http://127.0.0.1:8000/.

### Publish

GitHub Pages publishes the site from the root of `main`; `.nojekyll` turns off Jekyll processing. To host it elsewhere, copy `index.html`, `assets/`, `favicon.svg` and `site.webmanifest` to any static host. No configuration is needed.
