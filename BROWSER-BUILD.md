# Clinic browser build

Edit `src/clinic-source.html` for clinic features. The published `index.html` and
`assets/clinic-compat-20261223/` files are generated.

With Node.js 18 or later, run:

```sh
npm install
npm run build
```

The build translates the clinic scripts and Firebase 10.12.0 compatibility
libraries for Safari 11.1 and iOS 11.3, adds local JavaScript polyfills and
generates local Tailwind CSS. Firebase source libraries are in
`src/vendor/firebase-10.12.0/`. Their license is included with the source.
Commit the generated files with the source for GitHub Pages.
