// Compatibility entry point; the shared launcher chooses a free port.
process.argv[2] = 'demo';
await import('../../../scripts/start.mjs');
