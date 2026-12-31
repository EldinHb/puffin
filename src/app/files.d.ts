declare module '*.css?raw' {
  const text: string;
  export default text;
}
declare module '*.woff2?asset' {
  const path: string;
  export default path;
}

declare module '*.html?raw' {
  const text: string;
  export default text;
}

declare module '*.png?asset' {
  const path: string;
  export default path;
}
