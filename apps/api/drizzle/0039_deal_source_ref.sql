-- K72：deals 增加外部来源结构化引用（source_type/source_ref + live 唯一部分索引）。
-- 飞书成交同步（feishu-deals-sync）用它做绝对 1:1 匹配：同一外部记录永不可能绑出两条 live 成交。
-- 存量回填：从 payment_remark 的「记录：recXXX」提取（三步截取：先截到『；』，再修剪换行、句号），
-- 已在生产库对 live 行验证：138 条命中、138 个不同值、全部形如 rec + 字母数字。

ALTER TABLE deals ADD COLUMN source_type TEXT;
ALTER TABLE deals ADD COLUMN source_ref TEXT;

CREATE UNIQUE INDEX deals_source_ref_live_uq
  ON deals(source_type, source_ref)
  WHERE source_type IS NOT NULL AND source_ref IS NOT NULL AND deleted_at IS NULL;

-- 第 1 步：截取「记录：rec」之后到第一个『；』（无则到串尾）
UPDATE deals SET
  source_type = 'feishu_bitable',
  source_ref = substr(
    substr(payment_remark, instr(payment_remark, '记录：rec') + 3),
    1,
    CASE WHEN instr(substr(payment_remark, instr(payment_remark, '记录：rec') + 3), '；') > 0
         THEN instr(substr(payment_remark, instr(payment_remark, '记录：rec') + 3), '；') - 1
         ELSE length(payment_remark) END
  )
WHERE source_ref IS NULL AND payment_remark LIKE '%记录：rec%';

-- 第 2 步：修剪换行之后的补充段（如「recXXX\n历史备注：…」）
UPDATE deals SET source_ref = substr(source_ref, 1, instr(source_ref, char(10)) - 1)
WHERE source_ref LIKE '%' || char(10) || '%';

-- 第 3 步：修剪句号之后的内容
UPDATE deals SET source_ref = substr(source_ref, 1, instr(source_ref, '。') - 1)
WHERE source_ref LIKE '%。%';
