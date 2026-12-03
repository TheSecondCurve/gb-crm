import { describe, expect, it } from "vitest";

import {
  customerListQuerySchema,
  entitlementConvertSchema,
  entitlementEventListQuerySchema,
  entitlementListQuerySchema,
  entitlementPatchSchema,
  entitlementRedeemSchema,
  entitlementRevokeSchema,
  entitlementVoidSchema,
  entitlementWriteSchema,
} from "../src/index";

describe("K71 客户权益 schemas", () => {
  it("entitlementWriteSchema 校验必填字段与次数下限", () => {
    const ok = entitlementWriteSchema.parse({
      customerId: 10,
      title: "1v1 商业咨询",
    });
    expect(ok.totalCount).toBe(1);

    expect(
      entitlementWriteSchema.safeParse({ customerId: 10, title: "1v1", totalCount: 0 }).success,
    ).toBe(false);
    expect(entitlementWriteSchema.safeParse({ customerId: 10, title: "" }).success).toBe(false);
  });

  it("entitlementPatchSchema 必带 updatedAt 且支持清空 expiresAt", () => {
    const ok = entitlementPatchSchema.parse({
      totalCount: 3,
      expiresAt: null,
      updatedAt: 1700000000000,
    });
    expect(ok.totalCount).toBe(3);
    expect(ok.expiresAt).toBeNull();
    expect(entitlementPatchSchema.safeParse({ totalCount: 3 }).success).toBe(false);
  });

  it("redeem / revoke / void / convert 校验", () => {
    expect(entitlementRedeemSchema.parse({}).quantity).toBe(1);
    expect(entitlementRedeemSchema.safeParse({ quantity: 0 }).success).toBe(false);

    expect(entitlementRevokeSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(entitlementRevokeSchema.parse({ reason: "录错客户" }).reason).toBe("录错客户");

    expect(entitlementVoidSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(entitlementVoidSchema.parse({ reason: "客户已退款" }).reason).toBe("客户已退款");

    expect(entitlementConvertSchema.parse({}).dealIds).toBeUndefined();
    expect(entitlementConvertSchema.parse({ dealIds: [1, 2] }).dealIds).toEqual([1, 2]);
  });

  it("list / events / customerList 查询参数解析", () => {
    const q = entitlementListQuerySchema.parse({
      customerIds: "1,2,3",
      identityGroup: "sidong",
      expiringWithinDays: "30",
    });
    expect(q.status).toBe("active");
    expect(q.customerIds).toEqual([1, 2, 3]);
    expect(q.identityGroup).toBe("sidong");
    expect(q.expiringWithinDays).toBe(30);

    const eq = entitlementEventListQuerySchema.parse({
      customerId: "5",
      eventType: "redeem",
    });
    expect(eq.customerId).toBe(5);
    expect(eq.eventType).toBe("redeem");

    const cq = customerListQuerySchema.parse({ entitlementStatus: "active" });
    expect(cq.entitlementStatus).toBe("active");
  });
});
