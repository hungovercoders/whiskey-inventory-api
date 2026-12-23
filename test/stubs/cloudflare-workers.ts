// What `cloudflare:workers` is in a unit test: the Worker's bindings exist only
// in workerd, so here there are none. A unit test gives the code under test
// what it needs; anything that needs a real binding is a scenario's to prove.
export const env: Record<string, unknown> = {};
