import assert from 'node:assert/strict';
import test from 'node:test';
import { findings, photo, system, today } from './support.js';

const ALL_ACTIONS=['resize','add_shim','replace_part','engrave','reset_stones','polish'] as const;

async function registerStation(app:Awaited<ReturnType<typeof system>>,id='bench-1',actions:readonly string[]=[...ALL_ACTIONS]) {
    return app.doIt('/stations',{id,name:'授权加工工位 '+id,actions:[...actions],
        materials:['jade','gold','silver','crystal','pearl'],limit:4});
}

async function rev(app:Awaited<ReturnType<typeof system>>,id:string) {
    const view=await app.query('/items/'+id);
    return view.item.revision as number;
}

function application(id:string,over:Record<string,unknown>={}) {
    return {
        id:'mod-'+id, expected:7, station:'bench-1',
        buyer:{by:'buyer-'+id, at:today+1, ref:'buyer-confirm-'+id, note:'买家留言确认改圈'},
        scope:[{action:'resize',detail:'圈口按买家要求调整',target:'13号'}],
        ...over,
    };
}

test('买家确认的申请受理后旧证停止，工位接手才报完工，复验重测后才能续办发运',async t=>{
    const app=await system(t);
    await app.defaults();
    await registerStation(app);
    await app.order(['ring']);
    await app.ready('ring');
    assert.equal(await rev(app,'ring'),7);
    app.set(today+1);

    // 没有买家确认的申请被拒绝
    const noBuyer=await app.call('/items/ring/modifications',
        {id:'mod-nobuyer',expected:7,station:'bench-1',scope:[{action:'resize',detail:'x'}]},
        {role:'merchant',expect:422});
    assert.equal(noBuyer.code,'buyer_confirmation_required');

    // 其他商家不能为本件登记申请
    const stranger=await app.call('/items/ring/modifications',application('ring',{expected:7}),
        {role:'merchant',actor:'second',expect:403});
    assert.equal(stranger.code,'forbidden');

    const created=await app.doIt('/items/ring/modifications',application('ring',{expected:7}),{role:'merchant'});
    assert.equal(created.state,'applied');
    assert.equal(created.oldCertificate,'cert-ring');
    assert.equal(created.buyer.by,'buyer-ring');
    assert.equal(await rev(app,'ring'),8);

    // 工位未授权的动作不能进申请
    await registerStation(app,'bench-shim',['add_shim']);
    const outOfScopeStation=await app.call('/items/ring/modifications',
        application('ring',{id:'mod-2',expected:8,station:'bench-shim'}),
        {role:'merchant',expect:409});
    assert.equal(outOfScopeStation.code,'station_out_of_scope');

    // 工作台受理：旧证书在此时停止使用
    const accepted=await app.doIt('/modifications/mod-ring/accept',{expected:8});
    assert.equal(accepted.state,'accepted');
    assert.equal(accepted.stoppedAt,today+1);
    const certView=await app.query('/certificates/cert-ring',{role:'merchant'});
    assert.equal(certView.certificate.revokedAt,today+1);
    assert.equal(certView.effective,false);
    assert.equal(await rev(app,'ring'),9);

    // 受理后、交接前，另一位柜员也不能凭旧状态另行出库
    const earlyShip=await app.call('/waybills',{id:'ship-early',carrier:'truck',
        items:[{item:'ring',expected:9,seal:'seal-ring',photos:[photo('ship-early')]}]},
        {actor:'clerk-two',expect:409});
    assert.equal(earlyShip.code,'modification_open');

    // 交接动作不得超出申请范围
    const badHandoff=await app.call('/modifications/mod-ring/handoff',
        {expected:9,seal:'seal-ring',actions:['add_shim'],photos:[photo('hand-bad')]},{expect:409});
    assert.equal(badHandoff.code,'action_out_of_scope');

    app.set(today+2);
    const handed=await app.doIt('/modifications/mod-ring/handoff',
        {expected:9,seal:'seal-ring',actions:['resize'],photos:[photo('hand-ring')]});
    assert.equal(handed.modification.state,'handed');
    const atStation=await app.query('/items/ring');
    assert.equal(atStation.item.status,'processing');
    assert.equal(atStation.item.custodian,'station:bench-1');
    const handRev=atStation.item.revision as number;

    // 未实际接手不能登记结果；非指定工位被拒绝
    const earlyComplete=await app.call('/modifications/mod-ring/complete',{expected:handRev,
        results:[{action:'resize',done:true,result:'已改',photos:[photo('c-early')]}]},
        {role:'station',expect:409});
    assert.equal(earlyComplete.code,'not_taken_over');
    const intruder=await app.call('/modifications/mod-ring/takeover',{expected:handRev,photos:[photo('take-x')]},
        {role:'station',actor:'bench-2',expect:403});
    assert.equal(intruder.code,'forbidden');

    // workstation 岗位别名同样归一到 station 岗位，且指定工位可接手
    const taken=await app.doIt('/modifications/mod-ring/takeover',
        {expected:handRev,photos:[photo('take-ring')]},{role:'workstation',actor:'bench-1'});
    assert.equal(taken.state,'working');

    app.set(today+3);
    const completed=await app.doIt('/modifications/mod-ring/complete',{expected:await rev(app,'ring'),
        results:[{action:'resize',done:true,result:'圈口改至13号，接口焊接抛光',photos:[photo('resize-work')]}],
        note:'完工待复验'},{role:'station',actor:'bench-1'});
    assert.equal(completed.state,'completed');
    assert.equal(completed.completion.complete,true);
    // 改圈影响重量与外观依据；身份、材质仍由旧报告证明，先保留
    assert.deepEqual(completed.lostKeys,['weight','appearance']);
    assert.deepEqual(completed.retainedKeys,['identity','material']);
    const weightConclusion=completed.conclusions.find((c:{key:string})=>c.key==='weight');
    assert.equal(weightConclusion.status,'lost_basis');
    assert.match(weightConclusion.reason,/改圈口/);

    // 工位完工与柜台复验不在同一天：次日归柜
    app.set(today+5);
    const returned=await app.doIt('/modifications/mod-ring/return',
        {expected:await rev(app,'ring'),seal:'seal-ring',photos:[photo('return-ring')]},
        {role:'station',actor:'bench-1'});
    assert.equal(returned.modification.state,'reviewing');
    const atDesk=await app.query('/items/ring');
    assert.equal(atDesk.item.status,'recheck');
    assert.equal(atDesk.item.custodian,'desk');

    // 复验未结案时另一位柜员不能发出
    const blockedShip=await app.call('/waybills',{id:'ship-blocked',carrier:'truck',
        items:[{item:'ring',expected:atDesk.item.revision,seal:'seal-ring',photos:[photo('ship-blocked')]}]},
        {actor:'clerk-two',expect:409});
    assert.equal(blockedShip.code,'modification_open');

    // 柜台安排加工后重新检测：复用既有送检/报告/签证链路（新任务、新报告）
    app.set(today+6);
    const reassign=await app.doIt('/items/ring/assign',{id:'recheck-job',expected:await rev(app,'ring')});
    assert.equal(reassign.lab,'lab-a');
    await app.doIt('/assignments/recheck-job/sample',{expected:await rev(app,'ring'),
        seal:'seal-ring',photos:[photo('recheck-send')]});
    const reReport=await app.doIt('/assignments/recheck-job/report',{id:'report-recheck',
        expected:await rev(app,'ring'),seal:'seal-ring',measuredMg:8202,identifiedMaterial:'jade',
        findings:findings()},{role:'lab'});
    assert.equal(reReport.conforms,true);
    await app.doIt('/assignments/recheck-job/return',{expected:await rev(app,'ring'),
        seal:'seal-ring',photos:[photo('recheck-back')]},{role:'lab'});
    const afterCert=await app.doIt('/items/ring/certificate',
        {id:'cert-ring-after',report:'report-recheck',expected:await rev(app,'ring')});
    assert.equal(afterCert.report,'report-recheck');

    // 柜台复验结案：识别到加工后确实重新检测
    app.set(today+7);
    const reviewed=await app.doIt('/modifications/mod-ring/review',{expected:await rev(app,'ring'),
        decision:'approve',note:'加工后四项复检全部合格，重量8202mg',photos:[photo('review-overall')]});
    assert.equal(reviewed.modification.state,'approved');
    assert.equal(reviewed.modification.retested,true);
    assert.equal(reviewed.modification.recheckReport,'report-recheck');
    assert.equal(reviewed.certificate.id,'cert-ring-after');
    assert.deepEqual(reviewed.modification.conclusions
        .filter((c:{status:string})=>c.status==='reconfirmed').map((c:{key:string})=>c.key).sort(),
        ['appearance','weight']);

    // 结案后可凭新证书出库、承运、送达
    const bill=await app.doIt('/waybills',{id:'ship-after',carrier:'truck',
        items:[{item:'ring',expected:await rev(app,'ring'),seal:'seal-ring',photos:[photo('ship-after')]}]});
    assert.deepEqual(bill.certificates,['cert-ring-after']);
    await app.doIt('/waybills/ship-after/accept',{seals:['seal-ring']},{role:'carrier'});
    await app.doIt('/waybills/ship-after/deliver',{id:'deliver-after',recipient:'buyer',seals:['seal-ring']},{role:'carrier'});

    // 买家视角的变更前后档案与时间线
    const dossier=await app.query('/modifications/mod-ring',{role:'merchant'});
    assert.equal(dossier.before.certificate.id,'cert-ring');
    assert.equal(dossier.before.certificate.revokedAt,today+1);
    assert.equal(dossier.after.certificate.id,'cert-ring-after');
    assert.equal(dossier.after.retested,true);
    const kinds=dossier.timeline.map((e:{kind:string})=>e.kind);
    for (const kind of ['buyer_confirmed','application_accepted','old_certificate_stopped',
        'handed_to_station','station_takeover','completion_reported','returned_to_desk',
        'review_approve','post_certificate_issued']) {
        assert.ok(kinds.includes(kind),'时间线缺少 '+kind);
    }
    const record=await app.query('/items/ring/change-record',{role:'merchant'});
    assert.equal(record.cases.length,1);
    assert.equal(record.cases[0].modification.id,'mod-ring');

    // 影像索引能看到加工阶段证据；台账与对账完整
    const evidence=await app.query('/items/ring/evidence',{role:'merchant'});
    assert.ok(evidence.images.some((img:{where:{role:string}[]})=>img.where.some(w=>w.role==='processing')));
    assert.equal((await app.query('/desk/check-ledger')).ok,true);
    const reconcile=await app.query('/desk/reconcile');
    assert.equal(reconcile.ok,true,JSON.stringify(reconcile.issues));

    // 工位工作台与备用入口别名（结案任务在 history 中可见）
    const work=await app.query('/stations/bench-1/work?history=1',{role:'station'});
    assert.equal(work.jobs[0].id,'mod-ring');
    assert.equal(work.jobs[0].state,'approved');
    const aliasView=await app.query('/resizes/mod-ring');
    assert.equal(aliasView.modification.id,'mod-ring');
    const stations=await app.query('/stations',{role:'merchant'});
    assert.ok(stations.stations.some((s:{id:string;actions:string[];load:number})=>
        s.id==='bench-1'&&s.actions.includes('resize')));

    // 权限隔离
    assert.equal((await app.call('/modifications/mod-ring',undefined,
        {role:'merchant',actor:'second',expect:403})).code,'forbidden');
    assert.equal((await app.call('/modifications/mod-ring',undefined,
        {role:'station',actor:'bench-2',expect:403})).code,'forbidden');

    // 加工受理通知可由商家查阅签收
    const notice=await app.doIt('/items/ring/briefings',{id:'mod-notice',kind:'modification_accepted'});
    assert.equal(notice.basis,'mod-ring-accepted');
    const inbox=await app.query('/briefings?pending=1',{role:'merchant'});
    assert.ok(inbox.rows.some((r:{id:string;current:boolean})=>r.id==='mod-notice'&&r.current===true));
});

test('加垫片后重量依据失效；仅凭一张整体外观图不能批准，专项测重证据才可续办',async t=>{
    const app=await system(t);
    await app.defaults();
    await registerStation(app,'bench-shim',['add_shim','replace_part','engrave','reset_stones','polish','resize']);
    await app.order(['shim']);
    await app.ready('shim');

    app.set(today+1);
    await app.doIt('/items/shim/modifications',application('shim',{expected:7,station:'bench-shim',
        scope:[{action:'add_shim',detail:'戒圈内侧加垫片贴合'}]}),{role:'merchant'});
    await app.doIt('/modifications/mod-shim/accept',{expected:8});
    app.set(today+2);
    await app.doIt('/modifications/mod-shim/handoff',{expected:9,seal:'seal-shim',
        actions:['add_shim'],photos:[photo('shim-hand')]});
    await app.doIt('/modifications/mod-shim/takeover',{expected:10,photos:[photo('shim-take')]},
        {role:'station',actor:'bench-shim'});
    app.set(today+3);
    const completed=await app.doIt('/modifications/mod-shim/complete',{expected:11,results:[
        {action:'add_shim',done:true,result:'加装同材质垫片，加工后复称8268mg',photos:[photo('shim-done')],measuredMg:8268},
    ]},{role:'station',actor:'bench-shim'});
    assert.deepEqual(completed.lostKeys,['weight']);
    assert.deepEqual(completed.retainedKeys,['identity','material','appearance']);
    await app.doIt('/modifications/mod-shim/return',{expected:12,seal:'seal-shim',photos:[photo('shim-back')]},
        {role:'station',actor:'bench-shim'});

    app.set(today+4);
    // 只补一张整体外观图、没有逐结论确认：不能自动批准
    const onlyOverall=await app.call('/modifications/mod-shim/review',{expected:13,
        decision:'approve',note:'补了一张整体图，看起来没问题',photos:[photo('overall-shim')]},{expect:409});
    assert.equal(onlyOverall.code,'conclusion_unconfirmed');

    // 重量结论只用外观照片、不给测重值：拒绝
    const visualWeight=await app.call('/modifications/mod-shim/review',{expected:13,
        decision:'approve',note:'图片判断重量正常',
        confirmations:[{key:'weight',pass:true,result:'整体照片看不出变化',photos:[photo('overall-shim')]}]},
        {expect:422});
    assert.equal(visualWeight.code,'weight_measurement_required');

    // 专项测重证据 + 独立影像：批准并由复验直接签发续办证书（未再送实验室）
    const approved=await app.doIt('/modifications/mod-shim/review',{expected:13,
        decision:'approve',note:'柜台复称8268mg，垫片牢固，重量依据已重新确认',
        photos:[photo('overall-shim')],
        confirmations:[{key:'weight',pass:true,result:'柜台复称8268mg，与工位记录一致',
            measuredMg:8268,photos:[photo('shim-weigh')]}],
        certificateId:'cert-shim-after'});
    assert.equal(approved.modification.state,'approved');
    assert.equal(approved.modification.retested,false);
    assert.equal(approved.certificate.id,'cert-shim-after');
    assert.equal(approved.certificate.weightMg,8268);
    assert.equal(approved.certificate.continuation.method,'evidence');
    assert.deepEqual(approved.certificate.continuation.reconfirmed,['weight']);
    assert.deepEqual(approved.certificate.continuation.retained,['identity','material','appearance']);

    const bill=await app.doIt('/waybills',{id:'ship-shim',carrier:'truck',
        items:[{item:'shim',expected:await rev(app,'shim'),seal:'seal-shim',photos:[photo('ship-shim')]}]});
    assert.deepEqual(bill.certificates,['cert-shim-after']);
    assert.equal((await app.query('/desk/reconcile')).ok,true);
    const proof=await app.query('/waybills/ship-shim/proof');
    assert.deepEqual(proof.pieces[0].issues,[]);
});

test('未按申请完成的动作不能批准；换件与刻印镶石分别标注依据，共用一张图不能覆盖多维度',async t=>{
    const app=await system(t);
    await app.defaults();
    await registerStation(app,'bench-multi',['replace_part','engrave','reset_stones','resize']);
    await app.order(['mix']);
    await app.ready('mix');

    app.set(today+1);
    await app.doIt('/items/mix/modifications',application('mix',{expected:7,station:'bench-multi',scope:[
        {action:'replace_part',detail:'更换戒肩零件'},
        {action:'engrave',detail:'重新刻制字印'},
        {action:'reset_stones',detail:'重新固定主石'},
    ]}),{role:'merchant'});
    await app.doIt('/modifications/mod-mix/accept',{expected:8});
    app.set(today+2);
    await app.doIt('/modifications/mod-mix/handoff',{expected:9,seal:'seal-mix',
        actions:['replace_part','engrave','reset_stones'],
        photos:[photo('mix-hand')]});
    await app.doIt('/modifications/mod-mix/takeover',{expected:10,photos:[photo('mix-take')]},
        {role:'station',actor:'bench-multi'});
    app.set(today+3);
    const completed=await app.doIt('/modifications/mod-mix/complete',{expected:11,results:[
        {action:'replace_part',done:true,result:'更换同材质戒肩，新件称重',photos:[photo('part-done')],measuredMg:8231},
        {action:'engrave',done:true,result:'字印重新刻制清晰',photos:[photo('engrave-done')]},
        {action:'reset_stones',done:true,result:'主石重新镶固',photos:[photo('stones-done')]},
    ]},{role:'station',actor:'bench-multi'});
    assert.deepEqual(completed.lostKeys,['material','weight','appearance','engraving','stone_setting']);
    assert.deepEqual(completed.retainedKeys,['identity']);
    await app.doIt('/modifications/mod-mix/return',{expected:12,seal:'seal-mix',photos:[photo('mix-back')]},
        {role:'station',actor:'bench-multi'});

    app.set(today+4);
    // 同一张影像被两个维度的确认复用：拒绝自动批准
    const shared=await app.call('/modifications/mod-mix/review',{expected:13,decision:'approve',note:'全部确认',
        confirmations:[
            {key:'material',pass:true,result:'新件材质一致',photos:[photo('mix-material')]},
            {key:'weight',pass:true,result:'复称8231mg',measuredMg:8231,photos:[photo('mix-weight')]},
            {key:'appearance',pass:true,result:'外观正常',photos:[photo('mix-appearance')]},
            {key:'engraving',pass:true,result:'刻印完好',photos:[photo('shared-one')]},
            {key:'stone_setting',pass:true,result:'镶石完好',photos:[photo('shared-one')]},
        ]},{expect:409});
    assert.equal(shared.code,'shared_evidence');

    // 各维度专项证据齐备后批准
    const approved=await app.doIt('/modifications/mod-mix/review',{expected:13,decision:'approve',note:'逐项复验通过',
        confirmations:[
            {key:'material',pass:true,result:'新件经核对为同材质',photos:[photo('mix-material')]},
            {key:'weight',pass:true,result:'复称8231mg',measuredMg:8231,photos:[photo('mix-weight')]},
            {key:'appearance',pass:true,result:'整体外观与工艺完好',photos:[photo('mix-appearance')]},
            {key:'engraving',pass:true,result:'字印清晰完整',photos:[photo('engrave-check')]},
            {key:'stone_setting',pass:true,result:'镶石牢固无松动',photos:[photo('stones-check')]},
        ],certificateId:'cert-mix-after'});
    assert.equal(approved.modification.state,'approved');
    assert.equal((await app.query('/desk/reconcile')).ok,true);

    // 另一条分支：约定动作未按申请完成，批准被拦，驳回后旧证仍阻止出库
    await app.order(['bad'],{id:'sale-bad'});
    await app.ready('bad');
    app.set(today+10);
    await app.doIt('/items/bad/modifications',application('bad',{expected:7,station:'bench-multi'}),{role:'merchant'});
    await app.doIt('/modifications/mod-bad/accept',{expected:8});
    app.set(today+11);
    await app.doIt('/modifications/mod-bad/handoff',{expected:9,seal:'seal-bad',actions:['resize'],photos:[photo('bad-hand')]});
    await app.doIt('/modifications/mod-bad/takeover',{expected:10,photos:[photo('bad-take')]},
        {role:'station',actor:'bench-multi'});
    app.set(today+12);
    const incomplete=await app.doIt('/modifications/mod-bad/complete',{expected:11,results:[
        {action:'resize',done:false,result:'工位缺少对应工具，未能改圈',photos:[photo('bad-done')]},
    ]},{role:'station',actor:'bench-multi'});
    assert.equal(incomplete.completion.complete,false);
    const weightRow=incomplete.conclusions.find((c:{key:string})=>c.key==='weight');
    assert.match(weightRow.reason,/未按申请完成/);
    await app.doIt('/modifications/mod-bad/return',{expected:12,seal:'seal-bad',photos:[photo('bad-back')]},
        {role:'station',actor:'bench-multi'});
    app.set(today+13);
    const approveIncomplete=await app.call('/modifications/mod-bad/review',{expected:13,
        decision:'approve',note:'先批准再说'},{expect:409});
    assert.equal(approveIncomplete.code,'scope_not_fulfilled');
    const rejected=await app.doIt('/modifications/mod-bad/review',{expected:13,
        decision:'reject',note:'加工未完成，退回商家处理'});
    assert.equal(rejected.modification.state,'rejected');
    const cannotShip=await app.call('/waybills',{id:'ship-bad',carrier:'truck',
        items:[{item:'bad',expected:14,seal:'seal-bad',photos:[photo('ship-bad')]}]},{expect:409});
    assert.ok(['release_state','inactive_certificate','modification_open'].includes(cannotShip.code),cannotShip.code);
    const view=await app.query('/modifications/mod-bad',{role:'merchant'});
    assert.equal(view.modification.state,'rejected');
    assert.ok(view.timeline.some((e:{kind:string})=>e.kind==='review_reject'));
});

test('已列入待取运单的实物进入加工时旧单作废，承运人不能领取；已接货的单须先退交',async t=>{
    const app=await system(t);
    await app.defaults();
    await registerStation(app);
    await app.order(['w']);
    await app.ready('w');
    // 运单已创建但承运人尚未接货（待取）
    await app.doIt('/waybills',{id:'wb-pending',carrier:'truck',
        items:[{item:'w',expected:7,seal:'seal-w',photos:[photo('ship-w')]}]});

    app.set(today+1);
    await app.doIt('/items/w/modifications',application('w',{expected:8}),{role:'merchant'});
    await app.doIt('/modifications/mod-w/accept',{expected:9});
    // 受理即作废旧待取单：承运人此刻就不能领取，无需等到交接
    const oldBillAtAccept=await app.query('/waybills/wb-pending');
    assert.equal(oldBillAtAccept.waybill.voidedAt,today+1);
    assert.match(oldBillAtAccept.waybill.voidReason,/mod-w/);
    const acceptAtAccept=await app.call('/waybills/wb-pending/accept',{seals:['seal-w']},
        {role:'carrier',expect:409});
    assert.equal(acceptAtAccept.code,'waybill_voided');

    app.set(today+2);
    const hand=await app.doIt('/modifications/mod-w/handoff',{expected:10,seal:'seal-w',
        actions:['resize'],photos:[photo('hand-w')]});
    assert.deepEqual(hand.modification.voidedWaybills,['wb-pending']);
    // 交接时凭影像把保管链从承运人收回柜台再交工位，链不断
    assert.equal(hand.receipt.purpose,'processing_send');

    const oldBill=await app.query('/waybills/wb-pending');
    assert.equal(oldBill.waybill.voidedAt,today+1);
    const acceptDead=await app.call('/waybills/wb-pending/accept',{seals:['seal-w']},
        {role:'carrier',expect:409});
    assert.equal(acceptDead.code,'waybill_voided');
    const carrierWork=await app.query('/carrier/work',{role:'carrier'});
    assert.equal(carrierWork.waybills.find((b:{id:string})=>b.id==='wb-pending').next,'voided');
    const proof=await app.query('/waybills/wb-pending/proof',{role:'carrier'});
    assert.ok(proof.pieces[0].issues.includes('voided'));

    // 走完加工与证据复验，凭新证开新单
    await app.doIt('/modifications/mod-w/takeover',{expected:await rev(app,'w'),photos:[photo('take-w')]},{role:'station'});
    app.set(today+3);
    await app.doIt('/modifications/mod-w/complete',{expected:await rev(app,'w'),results:[
        {action:'resize',done:true,result:'改圈完成',photos:[photo('done-w')]}]},{role:'station'});
    await app.doIt('/modifications/mod-w/return',{expected:await rev(app,'w'),seal:'seal-w',photos:[photo('back-w')]},{role:'station'});
    app.set(today+4);
    await app.doIt('/modifications/mod-w/review',{expected:await rev(app,'w'),decision:'approve',note:'复验可发',
        confirmations:[
            {key:'weight',pass:true,result:'改圈后复称',measuredMg:8196,photos:[photo('w-weight')]},
            {key:'appearance',pass:true,result:'外观接口完好',photos:[photo('w-appear')]},
        ],certificateId:'cert-w-after'});
    const fresh=await app.doIt('/waybills',{id:'wb-fresh',carrier:'truck',
        items:[{item:'w',expected:await rev(app,'w'),seal:'seal-w',photos:[photo('fresh-w')]}]});
    assert.deepEqual(fresh.certificates,['cert-w-after']);
    const reconcile=await app.query('/desk/reconcile');
    assert.equal(reconcile.ok,true,JSON.stringify(reconcile.issues));

    // 已被承运人接货的运单不能直接加工
    await app.order(['a'],{id:'sale-a'});
    await app.ready('a');
    await app.doIt('/waybills',{id:'wb-acc',carrier:'truck',
        items:[{item:'a',expected:7,seal:'seal-a',photos:[photo('ship-a')]}]});
    await app.doIt('/waybills/wb-acc/accept',{seals:['seal-a']},{role:'carrier'});
    app.set(today+10);
    await app.doIt('/items/a/modifications',application('a',{expected:8}),{role:'merchant'});
    await app.doIt('/modifications/mod-a/accept',{expected:9});
    const blocked=await app.call('/modifications/mod-a/handoff',{expected:10,seal:'seal-a',
        actions:['resize'],photos:[photo('hand-a')]},{expect:409});
    assert.equal(blocked.code,'waybill_already_picked');
    // 作废的旧单也不能走拒收
    const rejectVoid=await app.call('/waybills/wb-pending/reject',{reason:'x',
        items:[{item:'w',seal:'seal-w',expected:12,photos:[photo('r')]}]},{role:'carrier',expect:409});
    assert.equal(rejectVoid.code,'waybill_voided');
});

test('工位登记与申请校验遵循编号、范围和岗位约束，普通未加工实物原流程不变',async t=>{
    const app=await system(t);
    await app.defaults();
    // 工位必须声明有效动作
    const badStation=await app.call('/stations',{id:'bench-x',name:'x',actions:['weld'],limit:1},{expect:422});
    assert.equal(badStation.code,'enum');
    await registerStation(app,'bench-1');
    const dup=await app.call('/stations',{id:'bench-1',name:'重复',actions:['resize'],limit:1},{expect:409});
    assert.equal(dup.code,'existing_id');
    const list=await app.query('/stations');
    assert.equal(list.stations.length,1);

    // 普通实物走完原流程（无加工单），队列仍指向签发/发运
    await app.order(['plain']);
    await app.ready('plain');
    const queue=await app.query('/desk/queue?stage=dispatch');
    assert.deepEqual(queue.items.map((i:{id:string})=>i.id),['plain']);
    const trace=await app.query('/items/plain');
    assert.deepEqual(trace.modifications,[]);
    const bill=await app.doIt('/waybills',{id:'plain-way',carrier:'truck',
        items:[app.piece('plain')]});
    assert.deepEqual(bill.certificates,['cert-plain']);
    await app.doIt('/waybills/plain-way/accept',{seals:['seal-plain']},{role:'carrier'});
    await app.doIt('/waybills/plain-way/deliver',{id:'plain-delivery',recipient:'buyer',seals:['seal-plain']},{role:'carrier'});
    assert.equal((await app.query('/desk/reconcile')).ok,true);
});

test('加工资料跨重启保留，同一请求编号重放取回原回执且台账完整',async t=>{
    const app=await system(t);
    await app.defaults();
    await registerStation(app);
    await app.order(['keep']);
    await app.ready('keep');
    app.set(today+1);
    const first=await app.call('/items/keep/modifications',application('keep',{expected:7}),
        {role:'merchant',key:'mod-create-key'});
    assert.equal(first.status,200);
    assert.equal(first.result.state,'applied');
    await app.restart();
    const view=await app.query('/modifications/mod-keep');
    assert.equal(view.modification.state,'applied');
    assert.equal(view.station.id,'bench-1');
    const replay=await app.call('/items/keep/modifications',application('keep',{expected:7}),
        {role:'merchant',key:'mod-create-key',expect:200});
    assert.equal(replay.replayed,true);
    assert.equal(replay.result.id,'mod-keep');
    assert.equal((await app.query('/desk/check-ledger')).ok,true);
});

test('顶级申请入口与岗位别名按同一套规则办理',async t=>{
    const app=await system(t);
    await app.defaults();
    await registerStation(app,'bench-1');
    await app.order(['top']);
    await app.ready('top');
    app.set(today+1);
    const created=await app.doIt('/modifications',{id:'mod-top',item:'top',expected:7,station:'bench-1',
        buyer:{by:'buyer-top',at:today+1},scope:[{action:'resize',detail:'改圈'}]},{role:'desk'});
    assert.equal(created.state,'applied');
    await app.doIt('/modifications/mod-top/accept',{expected:8});
    app.set(today+2);
    await app.doIt('/modifications/mod-top/handoff',{expected:9,seal:'seal-top',
        actions:['resize'],photos:[photo('top-hand')]});
    // 以 lab 岗位声明但操作员是指定工位编号时，同样按工位身份核对通过
    const taken=await app.doIt('/modifications/mod-top/takeover',{expected:10,photos:[photo('top-take')]},
        {role:'lab',actor:'bench-1'});
    assert.equal(taken.state,'working');
    // 非指定工位即使带 lab 岗位也被拒绝
    const other=await app.call('/modifications/mod-top/complete',{expected:11,results:[
        {action:'resize',done:true,result:'x',photos:[photo('top-done')]}]},
        {role:'lab',actor:'lab-a',expect:403});
    assert.equal(other.code,'forbidden');

    // 动词别名入口（finish/back/verify）指向同一办理规则，走通证据续办
    const finished=await app.doIt('/modifications/mod-top/finish',{expected:11,results:[
        {action:'resize',done:true,result:'改圈完成',photos:[photo('top-done')]}]},
        {role:'station',actor:'bench-1'});
    assert.equal(finished.state,'completed');
    await app.doIt('/modifications/mod-top/back',{expected:12,seal:'seal-top',photos:[photo('top-back')]},
        {role:'station',actor:'bench-1'});
    const verified=await app.doIt('/modifications/mod-top/verify',{expected:13,
        decision:'approve',note:'别名入口复验通过',
        confirmations:[
            {key:'weight',pass:true,result:'复称',measuredMg:8199,photos:[photo('top-weight')]},
            {key:'appearance',pass:true,result:'外观完好',photos:[photo('top-appear')]},
        ],certificateId:'cert-top-after'});
    assert.equal(verified.modification.state,'approved');
    assert.equal(verified.certificate.id,'cert-top-after');
});
