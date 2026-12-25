function f() { return new.target === undefined; } class C { x = new.target; } export const value = [f(), new C().x];
