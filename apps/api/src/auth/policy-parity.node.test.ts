import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { policy } from "@kiorex/engines";
import { LOCKED_PERMISSIONS, PERMISSIONS, ROLE_PERMISSIONS, effectivePermissions } from "./permissions";
import type { StaffRole } from "../generated/prisma/client";

/**
 * E02 parity: the live RBAC (permissions.ts) is NOT replaced. This test builds the equivalent @kiorex/engines policy set from it and proves
 * both give the same decision for every role x permission, that anything unknown is denied by default, that another tenant is always denied,
 * and that per-tenant overrides keep the engine and the live check in agreement (locked permissions and the OWNER cannot be changed).
 */
const ROLES = Object.keys(ROLE_PERMISSIONS) as StaffRole[];
const policiesFor = (perms: (r: StaffRole) => ReadonlySet<string>): policy.Policy[] =>
  ROLES.map((r) => ({ id: `rbac:${r}`, effect: "ALLOW" as const, roles: [r], actions: [...perms(r)], resourceTypes: ["*"], conditions: ["SAME_TENANT" as const] }));
const subject = (role: StaffRole, tenantId = "t1"): policy.Subject => ({ id: `u-${role}`, tenantId, roles: [role], attrs: {} });
const res = (tenantId = "t1"): policy.Resource => ({ type: "any", tenantId });

describe("E02 live RBAC == @kiorex/engines policy decisions", () => {
  const live = policiesFor((r) => ROLE_PERMISSIONS[r]);

  it("every role x every permission: same decision as the live check", () => {
    let n = 0;
    for (const r of ROLES) for (const p of PERMISSIONS) { assert.equal(policy.decide(live, subject(r), p, res()).allowed, ROLE_PERMISSIONS[r].has(p), `${r} ${p}`); n++; }
    assert.ok(n > 300);
  });
  it("default deny: an unknown permission, an unknown role and an empty policy set are all denied", () => {
    for (const r of ROLES) assert.equal(policy.decide(live, subject(r), "made.up", res()).allowed, false);
    assert.equal(policy.decide(live, { id: "x", tenantId: "t1", roles: ["INTRUDER"], attrs: {} }, "pos.sell", res()).allowed, false);
    assert.equal(policy.decide([], subject("OWNER"), "pos.sell", res()).allowed, false);
  });
  it("cross-tenant access is denied for every role and permission, even for the OWNER", () => {
    for (const r of ROLES) for (const p of PERMISSIONS) assert.equal(policy.decide(live, subject(r, "t1"), p, res("t2")).allowed, false, `${r} ${p}`);
  });
  it("OWNER holds every permission and no other role holds every permission", () => {
    assert.deepEqual([...ROLE_PERMISSIONS.OWNER].sort(), [...PERMISSIONS].sort());
    for (const r of ROLES.filter((x) => x !== "OWNER")) assert.ok(ROLE_PERMISSIONS[r].size < PERMISSIONS.length, r);
  });
  it("maker-checker permissions are never shared with the maker's role: rule approval needs a licensed role and is locked", () => {
    assert.ok((LOCKED_PERMISSIONS as readonly string[]).includes("safety.rule.approve"));
    for (const r of ["CASHIER", "ASSISTANT", "CHAIN_OPS", "BRANCH_MANAGER"] as StaffRole[]) assert.equal(ROLE_PERMISSIONS[r].has("safety.rule.approve"), false, r);
  });
  it("tenant overrides: engine and live check agree; locked permissions and the OWNER cannot be changed", () => {
    const overrides = [
      ...PERMISSIONS.map((p) => ({ role: "CASHIER" as StaffRole, permission: p as string, granted: true })),
      { role: "OWNER" as StaffRole, permission: "pos.sell", granted: false },
      { role: "PHARMACIST" as StaffRole, permission: "pos.sell", granted: false },
    ];
    const eff = (r: StaffRole) => effectivePermissions(r, overrides);
    const pol = policiesFor(eff);
    for (const r of ROLES) for (const p of PERMISSIONS) assert.equal(policy.decide(pol, subject(r), p, res()).allowed, eff(r).has(p), `${r} ${p}`);
    for (const p of LOCKED_PERMISSIONS) assert.equal(eff("CASHIER").has(p), ROLE_PERMISSIONS.CASHIER.has(p), `locked ${p} stays as shipped`);
    assert.equal(eff("OWNER").has("pos.sell"), true); assert.equal(eff("PHARMACIST").has("pos.sell"), false);
    assert.equal(eff("CASHIER").has("price.write"), true, "a non-locked grant works");
  });
  it("explicit deny beats allow in the engine; the live RBAC has no deny rules, so none is needed for parity", () => {
    const withDeny = [...live, { id: "deny", effect: "DENY" as const, roles: ["CASHIER"], actions: ["pos.sell"], resourceTypes: ["*"], conditions: [] }];
    assert.equal(policy.decide(withDeny, subject("CASHIER"), "pos.sell", res()).allowed, false);
    assert.equal(policy.decide(withDeny, subject("PHARMACIST"), "pos.sell", res()).allowed, true);
  });
});
