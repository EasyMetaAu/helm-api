// Static SVG logos are imported as URLs (Vite inlines the small ones, emits the rest).
declare module '*.svg' {
  const src: string;
  export default src;
}
