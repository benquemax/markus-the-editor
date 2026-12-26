/**
 * Monaco Language Detection Utility
 *
 * Maps file paths (local paths or canonical `ssh://` URIs) to Monaco Editor
 * language identifiers for syntax highlighting in CodeEditor and DiffViewer.
 */

const LANGUAGE_MAP: Record<string, string> = {
  // Web
  js: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',

  // Data formats
  json: 'json',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'ini',

  // Config files
  ini: 'ini',
  conf: 'ini',
  cfg: 'ini',
  env: 'ini',

  // Programming languages
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  scala: 'scala',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  swift: 'swift',
  m: 'objective-c',
  mm: 'objective-c',
  php: 'php',
  pl: 'perl',
  lua: 'lua',
  r: 'r',
  sql: 'sql',

  // Shell
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  ps1: 'powershell',

  // Markup
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  tex: 'latex',
  rst: 'restructuredtext',

  // Other
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  cmake: 'cmake',
  diff: 'diff',
  patch: 'diff',
  log: 'plaintext',
  txt: 'plaintext'
}

export function getLanguageFromPath(filePath: string | null): string {
  if (!filePath) return 'plaintext'

  const filename = filePath.split('/').pop()?.toLowerCase() || ''
  if (filename === 'dockerfile') return 'dockerfile'
  if (filename === 'makefile' || filename === 'gnumakefile') return 'makefile'
  if (filename === 'cmakelists.txt') return 'cmake'
  if (filename.startsWith('.env')) return 'ini'
  if (filename === '.gitignore' || filename === '.dockerignore') return 'ini'

  const ext = filename.includes('.') ? filename.split('.').pop() || '' : ''
  return LANGUAGE_MAP[ext] || 'plaintext'
}
