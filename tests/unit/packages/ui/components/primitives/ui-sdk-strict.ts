// UI SDK development warnings (a slot missing what its role needs, ARIA a
// role does not take) throw in strict mode, so a test that hits one fails.
Object.assign(globalThis, { __UI_SDK_STRICT__: true });
