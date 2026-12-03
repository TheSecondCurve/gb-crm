import { describe, expect, it } from "vitest";

import {
  customerIdentityBatchAssignSchema,
  customerIdentityUpsertSchema,
  customerListQuerySchema,
  identityRuleWriteSchema,
  identityTypePatchSchema,
  identityTypeWriteSchema,
  PIVOT_AXIS_KEYS,
} from "../src/index";

describe("K70 内部身份 schemas", () => {
  it("identityTypeWriteSchema 接受合法 code/groupCode 并拒绝非法 code", () => {
    const ok = identityTypeWriteSchema.parse({
      code: "sd_member",
      name: "女商私董",
      groupCode: "sidong",
      groupName: "私董",
      tier: 2,
    });
    expect(ok.enabled).toBe(true);
    expect(ok.tier).toBe(2);

    expect(
      identityTypeWriteSchema.safeParse({
        code: "Bad-Code",
        name: "非法",
        groupCode: "sidong",
        groupName: "私董",
      }).success,
    ).toBe(false);
    expect(
      identityTypeWriteSchema.safeParse({
        code: "a",
        name: "太短",
        groupCode: "sidong",
        groupName: "私董",
      }).success,
    ).toBe(false);
  });

  it("identityTypePatchSchema 禁止修改 code（strip）且必带 updatedAt", () => {
    const parsed = identityTypePatchSchema.parse({
      name: "新名称",
      updatedAt: 1700000000000,
    });
    expect(parsed.name).toBe("新名称");
    expect(identityTypePatchSchema.safeParse({ name: "缺时间戳" }).success).toBe(false);
  });

  it("identityRuleWriteSchema 校验四种有效期模式约束", () => {
    // fixed 需带 endsAt，且 endsAt >= startsAt
    expect(
      identityRuleWriteSchema.safeParse({
        identityTypeId: 2,
        targetType: "product",
        targetId: 10,
        validityMode: "fixed",
        startsAt: Date.UTC(2026, 7, 1),
        endsAt: Date.UTC(2027, 6, 31),
      }).success,
    ).toBe(true);
    expect(
      identityRuleWriteSchema.safeParse({
        identityTypeId: 2,
        targetType: "product",
        targetId: 10,
        validityMode: "fixed",
      }).success,
    ).toBe(false);
    expect(
      identityRuleWriteSchema.safeParse({
        identityTypeId: 2,
        targetType: "product",
        targetId: 10,
        validityMode: "fixed",
        startsAt: 2000,
        endsAt: 1000,
      }).success,
    ).toBe(false);

    // delivery 只能绑 delivery_type
    expect(
      identityRuleWriteSchema.safeParse({
        identityTypeId: 2,
        targetType: "product",
        targetId: 10,
        validityMode: "delivery",
      }).success,
    ).toBe(false);
    expect(
      identityRuleWriteSchema.safeParse({
        identityTypeId: 2,
        targetType: "delivery_type",
        targetId: 5,
        validityMode: "delivery",
      }).success,
    ).toBe(true);

    // rolling 必带 durationMonths
    expect(
      identityRuleWriteSchema.safeParse({
        identityTypeId: 2,
        targetType: "product",
        targetId: 10,
        validityMode: "rolling",
      }).success,
    ).toBe(false);
    expect(
      identityRuleWriteSchema.safeParse({
        identityTypeId: 2,
        targetType: "product",
        targetId: 10,
        validityMode: "rolling",
        durationMonths: 12,
      }).success,
    ).toBe(true);

    // permanent 无需起止日期
    const perm = identityRuleWriteSchema.parse({
      identityTypeId: 2,
      targetType: "product",
      targetId: 10,
      validityMode: "permanent",
    });
    expect(perm.includeGift).toBe(true);
  });

  it("customerIdentityUpsertSchema 与 batchAssign 校验时间顺序", () => {
    expect(
      customerIdentityUpsertSchema.safeParse({
        identityTypeId: 1,
        startsAt: 1000,
        endsAt: 2000,
      }).success,
    ).toBe(true);
    expect(
      customerIdentityUpsertSchema.safeParse({
        identityTypeId: 1,
        startsAt: 2000,
        endsAt: 1000,
      }).success,
    ).toBe(false);
    expect(
      customerIdentityBatchAssignSchema.safeParse({
        customerIds: [],
        identityTypeId: 1,
      }).success,
    ).toBe(false);
    expect(
      customerIdentityBatchAssignSchema.safeParse({
        customerIds: [1, 2],
        identityTypeId: 1,
      }).success,
    ).toBe(true);
  });

  it("customerListQuerySchema 支持 identityGroup/identity/identityKey/identityStatus/tagIds", () => {
    const q = customerListQuerySchema.parse({
      identityGroup: "sidong",
      identityStatus: "expired",
      tagIds: "1,2,3",
    });
    expect(q.identityGroup).toBe("sidong");
    expect(q.identityStatus).toBe("expired");
    expect(q.tagIds).toEqual([1, 2, 3]);

    const q2 = customerListQuerySchema.parse({
      identityKey: "sd_founder",
      identityStatus: "active",
    });
    expect(q2.identityKey).toBe("sd_founder");
  });

  it("PIVOT_AXIS_KEYS 包含 identityGroup 与 identity", () => {
    expect(PIVOT_AXIS_KEYS).toContain("identityGroup");
    expect(PIVOT_AXIS_KEYS).toContain("identity");
  });
});
