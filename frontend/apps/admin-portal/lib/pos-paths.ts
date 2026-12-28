/** A till screen: behind the till gate, and kept signed in while idle. Every POS page is one. */
export function isTillScreen(path: string): boolean {
  return path === '/pos' || path.startsWith('/pos/');
}
