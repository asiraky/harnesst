import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { mintDelegationToken, verifyDelegationToken } from "~/team/token.server";
import { mintAgentEventKey, verifyAgentEventKey } from "~/value/agent-key.server";

const key = randomBytes(32);

describe("agent event keys", () => {
  it("verifies to the environment it was minted for", () => {
    expect(verifyAgentEventKey(mintAgentEventKey("env123", key), key)).toBe("env123");
  });

  it("refuses a key whose environment was changed, or that another install signed", () => {
    const token = mintAgentEventKey("env123", key);
    expect(verifyAgentEventKey(token.replace("env123", "env124"), key)).toBeNull();
    expect(verifyAgentEventKey(token, randomBytes(32))).toBeNull();
    expect(verifyAgentEventKey("ednv_", key)).toBeNull();
    expect(verifyAgentEventKey("ednv_env123", key)).toBeNull();
  });

  it("can't be swapped with a delegation token for the same id", () => {
    const event = mintAgentEventKey("id1", key);
    const delegation = mintDelegationToken("id1", key);
    const signature = (token: string) => token.slice(token.lastIndexOf("."));
    const prefix = delegation.slice(0, delegation.lastIndexOf("."));
    expect(verifyAgentEventKey(`ednv_id1${signature(delegation)}`, key)).toBeNull();
    expect(verifyDelegationToken(`${prefix}${signature(event)}`, key)).toBeNull();
  });
});
