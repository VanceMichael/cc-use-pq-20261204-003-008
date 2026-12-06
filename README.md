# 珠宝送检与签证发运台

本机服务记录商家送检、独立机构领样和出报告、柜台签发证书及承运签收。每份报告和证书都关联一件实物。系统使用本地合成资料，检验结论来自操作员录入，影像以编号、SHA-256 和角度留档。

## 启动

需要 Node.js 22.16 及以上。安装锁定依赖后，可以编译、测试和运行标准演示。

```sh
npm run build
npm test
npm run demo
npm start
```

默认端口为 3000，仅监听 `127.0.0.1`。环境变量 `PORT` 和 `INSPECTION_DB` 指定端口和 SQLite 文件。本地可信客户端声明 `X-Inspection-User` 与 `X-Inspection-Role`。岗位为 `merchant`、`desk`、`lab`、`carrier` 或 `station`（授权工位；`workstation`、`bench` 头值归一到 `station`）。写入使用 JSON 与 `Idempotency-Key`，同一岗位、员工和请求编号重放完全相同的操作可取回原回执。校验失败不消耗业务版本。带 `expected` 的操作须使用当前物件版本，避免陈旧交割覆盖新的事实。

业务时间为 Unix 分钟整数。重量为毫克。监测时段为开始包含、终点不包含。同一封条只登记到一个物件。影像条目使用 {id, digest, caption}，要求多视角的操作不能重复使用同一摘要。实验室只看到自己经手的项目和证据，柜台可查看完整链路。

## 办理顺序

1. 柜台通过 `POST /merchants`、`/policies` 和 `/labs` 登记经营范围、必检项、重量容差、报告时限和机构能力。商家使用 `POST /orders` 登记目的地和若干实物。
2. `POST /items/:id/receive` 核对标签、外观、影像和封条。 `GET /items/:id/labs` 显示可分派机构和原因。 `POST /items/:id/assign` 以容量和独立性挑选机构。 `POST /assignments/:id/sample` 核对实物交到该机构。尚未交样时可用 `cancel` 撤销分派。
3. 机构在 `POST /assignments/:id/report` 提交测重、材质、封条及每项证据，`return` 归还实物。检查项包括 `identity`、`material`、`weight`、`appearance`，结果为 `pass`、`fail`、`uncertain`。机构不能为别人的任务签字。
4. 物件归还后，`POST /items/:id/certificate` 从该件的最新合格报告出证。 `POST /waybills` 按 `carrier`、多条 `items` 的实物编号、预期版本、封条和影像出库。承运岗按 `POST /waybills/:id/accept` 核对全部封条，再用 `deliver` 登记签收。在确认接货前可凭完整实物在 `reject` 退交。
5. 若报告或实物待核对，可通过 `POST /items/:id/holds` 暂停待办，以 `POST /holds/:id/resolve` 保存处理理由。机构发现异常可提交 `POST /assignments/:id/incident`，经原机构退样后由柜台在 `/incidents/:id/close` 决定重派或退回。柜台发出 `return-notice` 后由原商家核对封条并签收。
6. 柜台盘点先读取 `GET /desk/inventory`，再以当时封条和版本提交扫描。缺件可自动形成冻结单。通知由 `POST /items/:id/briefings` 针对真实业务事实签发，商家可在 `GET /briefings` 查阅并签收。
7. **发货前改圈口等少量加工续办**：戒指合格签证后，商家凭买家确认（`buyer:{by,at,ref?,note?}`，确认时间不得晚于当前业务时间）选择已登记授权工位，`POST /items/:id/modifications`（或顶级 `POST /modifications`，或别名 `/items/:id/resizes`、`/items/:id/alterations`）提交约定范围 `scope:[{action,detail,target?}]`。动作取值 `resize`（改圈口）、`add_shim`（增加垫片）、`replace_part`（替换零件）、`engrave`（刻印）、`reset_stones`（镶石）、`polish`（抛光）；工位由 `POST /stations` 登记并声明 `actions` 授权，`GET /stations` 供商家选择，`GET /stations/:id/work` 供工位查任务。
   - 柜台 `POST /modifications/:id/accept` 受理申请：加工前成品证书在该业务时刻置为停止适用（`certificate.revokedAt` 即旧证停用时点，原因关联加工单），此后出库、承运接货与送达均被既有证书校验拦截。
   - 柜台 `POST /modifications/:id/handoff` 把实物交工位，必须记录 `actions`（不得超出申请范围）、`seal` 封样与多视角影像；若该件已有未接货的待取运单，运单当场作废（`waybill.voidedAt`），保管链先收回柜台再交工位，旧单 `accept` 返回 `waybill_voided`，承运人工作台显示 `voided`；已被承运人接货的运单须先走拒收退交。
   - 工位 `POST /modifications/:id/takeover` 实际接手后，才能 `POST /modifications/:id/complete` 逐项登记 `results`（每个交接动作都要有结果、`done` 与影像，可附 `measuredMg`）；非指定工位一律 403，未接手登记返回 `not_taken_over`，范围外动作返回 `scope_exceeded`。系统按动作影响映射标出旧结论：加垫片使重量依据失效，换零件使重量/材质失效，刻印与镶石分别使刻印/镶石及外观依据失效，未按申请完成的约定动作同样标记失据原因；未触及的身份、材质等结论保持 `retained`。
   - 工位 `POST /modifications/:id/return` 归柜后进入柜台复验（完工与复验允许跨日，只校验时间先后）。柜台 `POST /modifications/:id/review` 以 `decision:"approve"|"reject"` 结案：申请有动作未完成时批准返回 `scope_not_fulfilled`；每个 `lost_basis` 结论必须由加工后合格复检报告（可走既有 `/items/:id/assign` 新任务与报告链路，系统据此记录 `retested` 与 `recheckReport`）或逐维度 `confirmations`（专项影像；重量维度须有 `measuredMg` 或复检报告；同一影像不得复用给多个维度）覆盖，否则分别返回 `conclusion_unconfirmed`、`weight_measurement_required`、`shared_evidence`。柜台整体外观图只留档，不能替代逐结论依据。
   - 批准后若已有加工后新证书（标准签证链路）则关联为 `newCertificate`；否则复验直接签发带 `continuation` 续办说明的新证书（保留旧证号、保留/重新确认的结论、是否重测），物件回到 `certified`，即可按原 `/waybills` 流程出库。加工单未结案期间 `POST /waybills` 对该件一律返回 `modification_open`，与柜员身份无关。驳回则案件关闭、旧证保持停用，需按退回等既有流程处理。未进入加工的普通实物完全沿用原流程。

## 查询

- `GET /orders/:id` 查订单进度，`GET /items/:id` 查实物及交接，`/items/:id/evidence` 查影像出现在哪些步骤。
- `GET /desk/queue` 区分待送样、待归还、待签发和不能放行。 `/desk/operations` 按订单列出需要处理的异常。
- `GET /labs/:id/work` 查机构任务，`/labs/:id/load?from=...&to=...` 核对历史在手任务，`/desk/report-coverage` 看必检覆盖。
- `GET /waybills/:id/proof` 核对出库影像链、证书和送达。 `GET /desk/reconcile` 检查实物、报告与所有运单的登记关系。
- `GET /desk/history` 按业务编号和值变更序查操作，`/desk/check-ledger` 复算事务及其前后关联。SQLite 写入原子保存已受理的事实、幂等回执和历史。示例和测试使用独立临时文件。
- 加工变更可查：`GET /modifications/:id`（柜台、原商家、指定工位）返回申请与买家确认、受理/旧证停止时点、交接动作与封样、接手、完工结论适用状态（`retained`/`lost_basis`/`reconfirmed`）、归柜与复验记录、是否重新检测、旧证与新证及按时间排序的 `timeline`；`GET /items/:id/modifications` 列全部加工单，`GET /items/:id/change-record` 聚合买家变更前后档案（`before` 旧证旧报告、`after` 新证与复检报告）。加工影像同时进入 `/items/:id/evidence` 的 `processing` 环节索引；`/desk/operations` 会列出受理申请、交接、接手、完工归柜与复验等待办。

代码按实物入场与证据、检验机构与报告、签证和发运、发货前加工续办、HTTP 接入和本地事务组织。演示验证从登记到实际签收的完整业务操作；`tests/modification.test.ts` 覆盖改圈、垫片、换件、刻印镶石、跨日复验、证据范围、运单作废与并发锁定。
