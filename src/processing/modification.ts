import {
    actionImpact, assertVersion, compare, conflict, distinct, find, forbid, invalid,
    openModificationStates, save, stationActionLabels,
    type Actor, type Certificate, type ConclusionApplicability, type ConclusionConfirmation,
    type ConclusionKey, type Modification, type ModificationCompletion, type ModificationReview,
    type Photo, type Report, type State, type Station, type StationAction,
} from '../model.js';
import { transfer, usablePhotos } from '../orders/intake.js';
import { fingerprint } from '../store/journal.js';

/* ---------------------------------- 查询 ---------------------------------- */

export function openModification(state:State,itemId:string):Modification|undefined {
    return Object.values(state.modifications)
        .filter(row=>row.item===itemId&&openModificationStates.includes(row.state))
        .sort((a,b)=>b.createdAt-a.createdAt||compare(b.id,a.id))[0];
}

export function registerStation(state:State,input:{
    id:string; name:string; actions:StationAction[]; materials:Station['materials']; limit:number;
},actor:Actor,at:number):Station {
    distinct(input.actions,'station_action_repeated','工位授权动作重复');
    distinct(input.materials,'station_material_repeated','工位材料范围重复');
    const station:Station={...input,registeredAt:at,registeredBy:actor.id};
    return save(state.stations,station.id,station);
}

export function listStations(state:State) {
    const load=new Map<string,number>();
    for (const mod of Object.values(state.modifications)) {
        if (openModificationStates.includes(mod.state)) {
            load.set(mod.station,(load.get(mod.station)??0)+1);
        }
    }
    return Object.values(state.stations)
        .sort((a,b)=>compare(a.id,b.id))
        .map(station=>({...station,load:load.get(station.id)??0}));
}

function nextJob(mod:Modification):string {
    switch(mod.state) {
        case 'applied': return 'desk_accept_application';
        case 'accepted': return 'desk_hand_to_station';
        case 'handed': return 'station_takeover';
        case 'working': return 'station_register_completion';
        case 'completed': return 'station_return_item';
        case 'reviewing': return 'desk_review_completion';
        case 'approved': return 'release_with_new_certificate';
        case 'rejected': return 'closed_rejected';
    }
}

export function stationWork(state:State,stationId:string,actor:Actor,at:number,includeClosed:boolean) {
    const station=find(state.stations,stationId,'station');
    if ((actor.role==='station'||actor.role==='lab')&&actor.id!==stationId) {
        forbid('工位只能查看自己的加工任务');
    }
    const jobs=Object.values(state.modifications)
        .filter(mod=>mod.station===stationId)
        .filter(mod=>includeClosed||!['approved','rejected'].includes(mod.state))
        .sort((a,b)=>a.createdAt-b.createdAt||compare(a.id,b.id));
    return {
        station:station.id,name:station.name,limit:station.limit,now:at,
        jobs:jobs.map(mod=>{
            const item=find(state.items,mod.item,'item');
            return {
                id:mod.id,item:mod.item,state:mod.state,next:nextJob(mod),revision:item.revision,
                seal:item.intake?.seal,scope:mod.scope,complete:mod.completion?.complete,
                lostKeys:mod.lostKeys,retainedKeys:mod.retainedKeys,retested:mod.retested,
                handoffAt:mod.handoff?.at,takenOverAt:mod.takenOverAt,
                completionAt:mod.completion?.at,returnedAt:mod.returnedAt,closedAt:mod.closedAt,
            };
        }),
    };
}

/* ---------------------------------- 申请 ---------------------------------- */

export function createModification(state:State,itemId:string,expected:number,data:{
    id:string; station:string; buyer:Modification['buyer']; reason?:string;
    scope:Modification['scope'];
},actor:Actor,at:number):Modification {
    const item=find(state.items,itemId,'item');
    const order=find(state.orders,item.order,'order');
    if (actor.role==='merchant'&&order.merchant!==actor.id) {
        forbid('不能为其他商家的实物登记加工申请');
    }
    assertVersion(item.revision,expected);
    if (!['certified','shipped'].includes(item.status)) {
        conflict('modification_state','只有检验合格并已签发成品证书的戒指可申请发货前加工');
    }
    const station=find(state.stations,data.station,'station');
    distinct(data.scope.map(row=>row.action),'scope_action_repeated','申请约定的加工动作重复');
    for (const scope of data.scope) {
        if (!station.actions.includes(scope.action)) {
            conflict('station_out_of_scope',`工位 ${station.id} 未获授权动作「${stationActionLabels[scope.action]}」`);
        }
    }
    if (openModification(state,itemId)) {
        conflict('modification_open','该实物已有在办的加工或复验，不能重复申请');
    }
    const cert=item.certificate?state.certificates[item.certificate]:undefined;
    if (!cert||cert.revokedAt!==undefined||cert.item!==itemId||cert.order!==item.order) {
        conflict('certificate_state','加工申请必须挂在加工前现行有效的成品证书上');
    }
    const mod:Modification={
        id:data.id,item:itemId,order:order.id,merchant:order.merchant,station:station.id,
        buyer:data.buyer,reason:data.reason,scope:data.scope,state:'applied',
        createdAt:at,createdBy:actor.id,oldCertificate:cert.id,
        conclusions:[],lostKeys:[],retainedKeys:[],retested:false,voidedWaybills:[],
    };
    save(state.modifications,mod.id,mod);
    item.revision+=1;
    return mod;
}

/**
 * 作废该件仍在待取（未接货、未拒收、未作废）的运单。
 * 已被承运人接货的运单不在此处理，由交接环节要求先走拒收退交。
 * 返回本次作废的运单编号。
 */
function voidPendingWaybills(state:State,mod:Modification,actor:Actor,at:number):string[] {
    const voided:string[]=[];
    const bills=Object.values(state.waybills)
        .filter(bill=>bill.items.includes(mod.item)&&bill.rejectedAt===undefined&&bill.voidedAt===undefined);
    for (const bill of bills) {
        if (bill.acceptedAt!==undefined) {
            continue;
        }
        bill.voidedAt=at;
        bill.voidReason=`加工申请 ${mod.id} 受理后实物状态变更为待加工，本待取运单作废，承运人不得领取`;
        bill.voidedBy=actor.id;
        mod.voidedWaybills.push(bill.id);
        voided.push(bill.id);
    }
    return voided;
}

/** 工作台受理经买家确认的申请：旧成品证书自此刻停止适用（可查证的停止时点）。 */
export function acceptModification(state:State,id:string,expected:number,actor:Actor,at:number):Modification {
    const mod=find(state.modifications,id,'modification');
    const item=find(state.items,mod.item,'item');
    assertVersion(item.revision,expected);
    if (mod.state!=='applied') {
        conflict('modification_state','加工申请已受理或已经结案');
    }
    const cert=find(state.certificates,mod.oldCertificate!,'certificate');
    if (item.certificate!==cert.id||cert.revokedAt!==undefined) {
        conflict('certificate_state','加工前证书已停止使用或已更换，不能受理本申请');
    }
    const scopeText=mod.scope.map(row=>stationActionLabels[row.action]).join('、');
    cert.revokedAt=at;
    cert.revokeReason=`加工申请 ${mod.id}（买家 ${mod.buyer.by} 确认，范围：${scopeText}）已受理，`
        +'加工前成品证书自此时停止适用，待加工完工与柜台复验后按续办资料确认可发';
    mod.state='accepted';
    mod.acceptedAt=at;
    mod.acceptedBy=actor.id;
    mod.stoppedAt=at;
    // 实物已在待取运单上时，受理即作废旧单，承运人不能再领取。
    voidPendingWaybills(state,mod,actor,at);
    item.revision+=1;
    return mod;
}

/* ---------------------------------- 交接 ---------------------------------- */

/** 柜台把实物交到工位：记录允许动作与封样；同时作废该件待取运单并收回保管链。 */
export function handOffModification(state:State,id:string,expected:number,data:{
    seal:string; actions:StationAction[]; photos:Photo[];
},actor:Actor,at:number):{modification:Modification;receipt:unknown} {
    const mod=find(state.modifications,id,'modification');
    const item=find(state.items,mod.item,'item');
    const station=find(state.stations,mod.station,'station');
    assertVersion(item.revision,expected);
    if (mod.state!=='accepted') {
        conflict('handoff_state','申请尚未受理或实物已经交接');
    }
    if (item.intake?.seal!==data.seal||state.seals[data.seal]!==item.definition.id) {
        conflict('seal_mismatch','交接封样与入仓封条登记不一致');
    }
    distinct(data.actions,'handoff_action_repeated','交接允许动作重复登记');
    for (const action of data.actions) {
        if (!mod.scope.some(row=>row.action===action)) {
            conflict('action_out_of_scope',`交接动作「${stationActionLabels[action]}」超出买家确认的申请范围`);
        }
        if (!station.actions.includes(action)) {
            conflict('station_out_of_scope',`工位 ${station.id} 未授权动作「${stationActionLabels[action]}」`);
        }
    }
    usablePhotos(data.photos,1);

    // 已被承运人接货的运单无法在柜台交接：须先按拒收流程退交。
    const picked=Object.values(state.waybills).find(bill=>
        bill.items.includes(item.definition.id)&&bill.rejectedAt===undefined
        &&bill.voidedAt===undefined&&bill.acceptedAt!==undefined);
    if (picked) {
        conflict('waybill_already_picked',`运单 ${picked.id} 已被承运人接货，须先按拒收流程退交后才能加工`);
    }
    // 受理时可能已作废待取运单；这里兜底处理尚未作废的单。
    voidPendingWaybills(state,mod,actor,at);
    // 出库时保管链已转到承运人；若旧单作废后实物才交到工位，先凭交接影像收回柜台，保证交接链连续。
    if (item.custodian&&item.custodian.startsWith('carrier:')) {
        transfer(item,'desk',data.seal,data.photos,'waybill_void',actor,at);
    }
    const receipt=transfer(item,'station:'+station.id,data.seal,data.photos,'processing_send',actor,at);

    mod.handoff={seal:data.seal,actions:data.actions,photos:data.photos,by:actor.id,at};
    mod.state='handed';
    item.status='processing';
    return {modification:mod,receipt};
}

/** 加工方只有实际接手后才能登记结果。 */
export function takeOverModification(state:State,id:string,expected:number,photos:Photo[]|undefined,
    actor:Actor,at:number):Modification {
    const mod=find(state.modifications,id,'modification');
    const item=find(state.items,mod.item,'item');
    assertVersion(item.revision,expected);
    if (actor.id!==mod.station) {
        forbid('只有申请指定的授权工位可以接手加工');
    }
    if (mod.state==='working'||mod.state==='completed'||mod.state==='reviewing') {
        conflict('takeover_done','工位已经登记接手');
    }
    if (mod.state!=='handed') {
        conflict('not_taken_over','柜台尚未把实物交到本工位');
    }
    if (item.custodian!=='station:'+mod.station) {
        conflict('custody_state','实物不在本工位保管，不能登记接手');
    }
    if (mod.handoff&&mod.handoff.at>at) {
        conflict('handoff_time','接手时间早于柜台交接时间');
    }
    if (photos) {
        usablePhotos(photos,1);
    }
    mod.state='working';
    mod.takenOverAt=at;
    mod.takenOverBy=actor.id;
    mod.takeoverPhotos=photos;
    item.revision+=1;
    return mod;
}

/* ---------------------------------- 完工 ---------------------------------- */

/** 依据约定范围与实际完工动作，标出旧结论的适用状态；未触及且仍有旧证支撑的先保留。 */
function analyseConclusions(state:State,mod:Modification,
    results:ModificationCompletion['results']):ConclusionApplicability[] {
    const oldCert=mod.oldCertificate?state.certificates[mod.oldCertificate]:undefined;
    const oldReport:Report|undefined=oldCert?state.reports[oldCert.report]:undefined;
    const rows=new Map<ConclusionKey,ConclusionApplicability>();
    const put=(key:ConclusionKey,init:Partial<ConclusionApplicability>={})=>{
        if (!rows.has(key)) {
            rows.set(key,{key,status:'retained',...init});
        }
    };
    if (oldReport) {
        for (const finding of oldReport.findings) {
            put(finding.check,{check:finding.check,oldOutcome:finding.outcome,oldReport:oldReport.id});
        }
    }
    const appearance=oldReport?.findings.find(row=>row.check==='appearance');
    const scopeKeys=new Set<ConclusionKey>(mod.scope.flatMap(scope=>actionImpact[scope.action]));
    // 戒指的刻印、镶石结论挂靠旧报告的外观检查与影像作为变更前依据。
    for (const key of ['engraving','stone_setting'] as ConclusionKey[]) {
        if (scopeKeys.has(key)) {
            put(key,{check:'appearance',oldOutcome:appearance?.outcome,oldReport:oldReport?.id});
        }
    }
    const byAction=new Map(results.map(row=>[row.action,row]));
    const markLost=(key:ConclusionKey,reason:string)=>{
        const row=rows.get(key)??{key,status:'retained' as const};
        row.status='lost_basis';
        row.reason=reason;
        rows.set(key,row);
    };
    for (const action of mod.handoff!.actions) {
        const row=byAction.get(action);
        if (!row) {
            continue;
        }
        const label=stationActionLabels[action];
        if (row.done) {
            for (const key of actionImpact[action]) {
                markLost(key,`实际完成「${label}」，${dimensionText(key)}的原有检验依据已发生变化`);
            }
        } else {
            // 没有按申请完成：约定范围对应的旧结论不能继续沿用工单前依据。
            for (const key of actionImpact[action]) {
                markLost(key,`约定「${label}」未按申请完成，${dimensionText(key)}失去继续适用的依据`);
            }
        }
    }
    return [...rows.values()].sort((a,b)=>conclusionOrder(a.key)-conclusionOrder(b.key));
}

function conclusionOrder(key:ConclusionKey):number {
    return ['identity','material','weight','appearance','engraving','stone_setting'].indexOf(key);
}

function dimensionText(key:ConclusionKey):string {
    switch(key) {
        case 'identity': return '身份';
        case 'material': return '材质';
        case 'weight': return '重量';
        case 'appearance': return '外观';
        case 'engraving': return '刻印';
        case 'stone_setting': return '镶石完好';
    }
}

export function completeModification(state:State,id:string,expected:number,data:{
    results:ModificationCompletion['results']; note?:string; photos:Photo[];
},actor:Actor,at:number):Modification {
    const mod=find(state.modifications,id,'modification');
    const item=find(state.items,mod.item,'item');
    const order=find(state.orders,item.order,'order');
    assertVersion(item.revision,expected);
    if (actor.id!==mod.station) {
        forbid('只有申请指定的授权工位可以登记完工');
    }
    if (mod.state==='handed') {
        conflict('not_taken_over','加工方尚未实际接手，不能登记完工结果');
    }
    if (mod.state!=='working') {
        conflict('completion_state','当前阶段不能登记完工结果');
    }
    if (item.custodian!=='station:'+mod.station) {
        conflict('custody_state','实物不在工位保管，不能登记完工');
    }
    if (mod.takenOverAt!==undefined&&mod.takenOverAt>at) {
        conflict('completion_time','完工时间早于接手时间');
    }
    const permitted=mod.handoff!.actions;
    distinct(data.results.map(row=>row.action),'completion_action_repeated','完工登记的动作重复');
    for (const row of data.results) {
        if (!permitted.includes(row.action)) {
            conflict('scope_exceeded',`完工声明包含交接范围之外的动作「${stationActionLabels[row.action]}」`);
        }
        usablePhotos(row.photos,order.policy.evidencePerFinding);
    }
    const registered=new Set(data.results.map(row=>row.action));
    for (const action of permitted) {
        if (!registered.has(action)) {
            conflict('completion_scope_missing',`交接动作「${stationActionLabels[action]}」缺少完工登记`);
        }
    }
    const complete=data.results.every(row=>row.done);
    const conclusions=analyseConclusions(state,mod,data.results);
    mod.completion={at,by:actor.id,results:data.results,photos:data.photos,note:data.note,complete};
    mod.conclusions=conclusions;
    mod.lostKeys=conclusions.filter(row=>row.status==='lost_basis').map(row=>row.key);
    mod.retainedKeys=conclusions.filter(row=>row.status==='retained').map(row=>row.key);
    mod.state='completed';
    item.revision+=1;
    return mod;
}

/** 工位完工后把实物归还柜台，进入柜台复验（日期可以不同，只校验时间先后）。 */
export function returnModification(state:State,id:string,expected:number,seal:string,photos:Photo[],
    actor:Actor,at:number):{modification:Modification;receipt:unknown} {
    const mod=find(state.modifications,id,'modification');
    const item=find(state.items,mod.item,'item');
    assertVersion(item.revision,expected);
    if (actor.id!==mod.station) {
        forbid('只有申请指定的授权工位可以归还实物');
    }
    if (mod.state!=='completed') {
        conflict('return_state','完工尚未登记或实物已经归柜');
    }
    if (item.custodian!=='station:'+mod.station) {
        conflict('custody_state','实物不在工位保管，不能归还');
    }
    if (item.intake?.seal!==seal) {
        conflict('seal_mismatch','归还封条与封样不符');
    }
    usablePhotos(photos,1);
    const receipt=transfer(item,'desk',seal,photos,'processing_return',actor,at);
    mod.state='reviewing';
    mod.returnedAt=at;
    mod.returnedBy=actor.id;
    item.status='recheck';
    return {modification:mod,receipt};
}

/* ---------------------------------- 复验 ---------------------------------- */

interface CoverageResult {
    report?:Report;
    basis:Map<ConclusionKey,string>;
}

function coversWithReport(report:Report|undefined,key:ConclusionKey,policyMinimum:number):boolean {
    if (!report||!report.conforms) {
        return false;
    }
    const check:ConclusionKey=key==='engraving'||key==='stone_setting'?'appearance':key;
    const finding=report.findings.find(row=>row.check===check);
    return !!finding&&finding.outcome==='pass'
        &&new Set(finding.photos.map(photo=>photo.digest)).size>=policyMinimum;
}

function resolveCoverage(state:State,mod:Modification,data:{
    confirmations:ConclusionConfirmation[]; recheckReport?:string;
}):CoverageResult {
    const order=find(state.orders,mod.order,'order');
    let report:Report|undefined;
    if (data.recheckReport) {
        report=find(state.reports,data.recheckReport,'report');
        if (report.item!==mod.item||!mod.completion||report.at<mod.completion.at) {
            conflict('recheck_binding','指定的复验报告不属于本件加工之后的事实');
        }
    } else if (mod.completion) {
        // 自动识别加工完工之后实际提交的最新检测报告，用来证明“是否又重新检测”。
        report=Object.values(state.reports)
            .filter(row=>row.item===mod.item&&row.at>=mod.completion!.at)
            .sort((a,b)=>a.at-b.at||compare(a.id,b.id)).at(-1);
    }
    const digestOwners=new Map<string,Set<ConclusionKey>>();
    for (const confirmation of data.confirmations) {
        for (const photo of confirmation.photos) {
            const owners=digestOwners.get(photo.digest)??new Set<ConclusionKey>();
            owners.add(confirmation.key);
            digestOwners.set(photo.digest,owners);
        }
    }
    for (const confirmation of data.confirmations) {
        if (!confirmation.pass) {
            continue;
        }
        usablePhotos(confirmation.photos,1);
        if (confirmation.key==='weight'
            &&confirmation.measuredMg===undefined
            &&!coversWithReport(report,'weight',order.policy.evidencePerFinding)) {
            invalid('weight_measurement_required','重量结论须有重新测重数值或加工后合格复检报告，不能凭整体外观图确认');
        }
    }
    const basis=new Map<ConclusionKey,string>();
    for (const row of mod.conclusions) {
        if (row.status!=='lost_basis') {
            continue;
        }
        if (coversWithReport(report,row.key,order.policy.evidencePerFinding)) {
            const check:ConclusionKey=row.key==='engraving'||row.key==='stone_setting'?'appearance':row.key;
            basis.set(row.key,`retest:${report!.id}:${check}`);
            continue;
        }
        const confirmation=data.confirmations.find(c=>c.key===row.key);
        if (!confirmation||!confirmation.pass) {
            continue;
        }
        const reusedAcrossDimensions=confirmation.photos.some(photo=>{
            const owners=digestOwners.get(photo.digest);
            return !!owners&&owners.size>1;
        });
        if (reusedAcrossDimensions) {
            conflict('shared_evidence','同一张影像不能同时充当多个不同结论维度的复验依据');
        }
        basis.set(row.key,`review:${confirmation.result.slice(0,80)}`);
    }
    const missing=mod.conclusions.filter(row=>row.status==='lost_basis'&&!basis.has(row.key)).map(row=>row.key);
    if (missing.length) {
        conflict('conclusion_unconfirmed','以下失去适用依据的旧结论尚未取得加工后复检或专项证据：'+missing.join('、'));
    }
    return {report,basis};
}

export interface ReviewResult {
    modification:Modification;
    certificate?:Certificate;
}

export function reviewModification(state:State,id:string,expected:number,data:{
    decision:'approve'|'reject'; note:string; photos:Photo[];
    confirmations:ConclusionConfirmation[]; recheckReport?:string; certificateId?:string;
},actor:Actor,at:number):ReviewResult {
    const mod=find(state.modifications,id,'modification');
    const item=find(state.items,mod.item,'item');
    const order=find(state.orders,item.order,'order');
    assertVersion(item.revision,expected);
    if (mod.state!=='reviewing') {
        conflict('review_state','实物尚未完工归柜复验，或该加工已经结案');
    }
    if (!mod.completion||mod.completion.at>at) {
        conflict('review_time','复验时间早于工位完工时间');
    }
    const review:ModificationReview={
        at,by:actor.id,decision:data.decision,note:data.note,photos:data.photos,
        confirmations:data.confirmations,recheckReport:data.recheckReport,
    };
    if (data.decision==='reject') {
        mod.review=review;
        mod.state='rejected';
        mod.closedAt=at;
        item.status='held';
        item.issue='加工复验未通过：'+data.note;
        item.revision+=1;
        return {modification:mod};
    }
    if (!mod.completion.complete) {
        conflict('scope_not_fulfilled','申请范围内存在未按约定完成的动作，不能自动批准可发；请驳回或退回重新加工');
    }
    const {report,basis}=resolveCoverage(state,mod,data);
    for (const row of mod.conclusions) {
        if (row.status==='lost_basis') {
            row.status='reconfirmed';
            row.basis=basis.get(row.key);
        }
    }
    mod.retested=!!report;
    mod.recheckReport=report?.id;
    review.recheckReport=report?.id;
    mod.review=review;
    mod.state='approved';
    mod.closedAt=at;

    let certificate=item.certificate?state.certificates[item.certificate]:undefined;
    if (certificate&&certificate.id!==mod.oldCertificate&&certificate.revokedAt===undefined) {
        // 已通过标准复检流程签发了新证书：把续办关系补记到新证上。
        certificate.continuation={
            modification:mod.id,basedOn:mod.oldCertificate!,
            method:report?'retest':'evidence',retained:mod.retainedKeys,reconfirmed:mod.lostKeys,retested:!!report,
        };
        mod.newCertificate=certificate.id;
    } else {
        const oldCert=find(state.certificates,mod.oldCertificate!,'certificate');
        const certId=data.certificateId??('cert-'+mod.id.slice(0,48));
        let reportId=oldCert.report;
        let material=oldCert.material;
        let weightMg=oldCert.weightMg;
        let evidenceDigest=oldCert.evidenceDigest;
        let method:'retest'|'evidence'='evidence';
        if (report) {
            reportId=report.id;
            material=report.identifiedMaterial;
            weightMg=report.measuredMg;
            method='retest';
            evidenceDigest=fingerprint({intake:item.intake,report,received:item.transfers.at(-1)});
        } else {
            const weightConfirm=data.confirmations.find(row=>row.key==='weight'&&row.measuredMg!==undefined);
            if (weightConfirm?.measuredMg!==undefined) {
                weightMg=weightConfirm.measuredMg;
            }
        }
        certificate={
            id:certId,item:item.definition.id,order:item.order,serial:item.intake!.seal,report:reportId,
            policy:order.policy.id,material,weightMg,evidenceDigest,issuedAt:at,issuedBy:actor.id,
            continuation:{modification:mod.id,basedOn:oldCert.id,method,
                retained:mod.retainedKeys,reconfirmed:mod.lostKeys,retested:!!report},
        };
        save(state.certificates,certificate.id,certificate);
        item.certificate=certificate.id;
        mod.newCertificate=certificate.id;
        item.status='certified';
        item.issue=undefined;
        item.revision+=1;
    }
    return {modification:mod,certificate};
}

/* ---------------------------------- 查询视图 ---------------------------------- */

interface TimelineEvent {at:number;kind:string;by?:string;text:string;ref?:string}

function buildTimeline(state:State,mod:Modification):TimelineEvent[] {
    const events:TimelineEvent[]=[
        {at:mod.createdAt,kind:'application_created',by:mod.createdBy,
            text:'商家提交经买家确认的加工申请（'+mod.scope.map(s=>stationActionLabels[s.action]).join('、')+'）',ref:mod.id},
        {at:mod.buyer.at,kind:'buyer_confirmed',by:mod.buyer.by,
            text:'买家确认加工申请'+(mod.buyer.ref?'（凭据 '+mod.buyer.ref+'）':''),ref:mod.buyer.ref},
    ];
    if (mod.acceptedAt!==undefined) {
        events.push({at:mod.acceptedAt,kind:'application_accepted',by:mod.acceptedBy,
            text:'工作台受理申请；加工前旧证书停止适用',ref:mod.oldCertificate});
        events.push({at:mod.stoppedAt??mod.acceptedAt,kind:'old_certificate_stopped',
            text:'旧成品证书 '+mod.oldCertificate+' 停止用于出库',ref:mod.oldCertificate});
    }
    for (const billId of mod.voidedWaybills) {
        const bill=state.waybills[billId];
        if (bill?.voidedAt!==undefined) {
            events.push({at:bill.voidedAt,kind:'waybill_voided',by:bill.voidedBy,
                text:'待取运单 '+billId+' 作废，承运人不得领取',ref:billId});
        }
    }
    if (mod.handoff) {
        events.push({at:mod.handoff.at,kind:'handed_to_station',by:mod.handoff.by,
            text:'柜台将实物交工位 '+mod.station+'，记录动作：'+mod.handoff.actions.map(a=>stationActionLabels[a]).join('、')
                +'，封样 '+mod.handoff.seal,ref:mod.station});
    }
    if (mod.takenOverAt!==undefined) {
        events.push({at:mod.takenOverAt,kind:'station_takeover',by:mod.takenOverBy,
            text:'工位 '+mod.station+' 实际接手实物'});
    }
    if (mod.completion) {
        events.push({at:mod.completion.at,kind:'completion_reported',by:mod.completion.by,
            text:mod.completion.complete?'工位登记完工，约定动作均已处理':'工位完工登记显示未按申请完成'});
    }
    if (mod.returnedAt!==undefined) {
        events.push({at:mod.returnedAt,kind:'returned_to_desk',by:mod.returnedBy,
            text:'加工实物归柜，进入柜台复验'});
    }
    if (mod.review) {
        events.push({at:mod.review.at,kind:'review_'+mod.review.decision,by:mod.review.by,
            text:mod.review.decision==='approve'?'柜台复验通过，确认加工后可发':'柜台复验驳回：'+mod.review.note});
    }
    const newCert=mod.newCertificate?state.certificates[mod.newCertificate]:undefined;
    if (newCert) {
        events.push({at:newCert.issuedAt,kind:'post_certificate_issued',by:newCert.issuedBy,
            text:newCert.continuation?.method==='retest'?'加工后经重新检测签发新证书':'凭加工后证据续办签发新证书',
            ref:newCert.id});
    }
    return events.sort((a,b)=>a.at-b.at||compare(a.kind,b.kind));
}

export function assembleView(state:State,mod:Modification) {
    const item=find(state.items,mod.item,'item');
    const station=find(state.stations,mod.station,'station');
    const oldCertificate=mod.oldCertificate?state.certificates[mod.oldCertificate]:undefined;
    const newCertificate=mod.newCertificate?state.certificates[mod.newCertificate]:undefined;
    const oldReport=oldCertificate?state.reports[oldCertificate.report]:undefined;
    const recheckReport=mod.recheckReport?state.reports[mod.recheckReport]:undefined;
    return {
        modification:mod,
        item:{id:item.definition.id,status:item.status,revision:item.revision,custodian:item.custodian,
            seal:item.intake?.seal,definition:item.definition},
        station,
        before:{certificate:oldCertificate??null,report:oldReport??null,
            findings:oldReport?.findings??[]},
        after:{certificate:newCertificate??null,recheckReport:recheckReport??null,
            retested:mod.retested,conclusions:mod.conclusions},
        timeline:buildTimeline(state,mod),
    };
}

export function modificationView(state:State,id:string,actor:Actor) {
    const mod=find(state.modifications,id,'modification');
    const order=find(state.orders,mod.order,'order');
    if (actor.role==='merchant'&&order.merchant!==actor.id) {
        forbid('不能查询其他商家的加工变更资料');
    }
    if (actor.role==='station'&&mod.station!==actor.id) {
        forbid('工位只能查询自己经手的加工资料');
    }
    return assembleView(state,mod);
}

export function listItemModifications(state:State,itemId:string,actor:Actor) {
    const item=find(state.items,itemId,'item');
    const order=find(state.orders,item.order,'order');
    if (actor.role==='merchant'&&order.merchant!==actor.id) {
        forbid('不能查询其他商家实物的加工资料');
    }
    if (actor.role!=='desk'&&actor.role!=='merchant') {
        forbid('加工申请资料只供柜台与商家查询');
    }
    return Object.values(state.modifications)
        .filter(mod=>mod.item===itemId)
        .sort((a,b)=>a.createdAt-b.createdAt||compare(a.id,b.id))
        .map(mod=>({
            id:mod.id,state:mod.state,station:mod.station,createdAt:mod.createdAt,
            buyer:mod.buyer,scope:mod.scope,complete:mod.completion?.complete,
            lostKeys:mod.lostKeys,retainedKeys:mod.retainedKeys,retested:mod.retested,
            oldCertificate:mod.oldCertificate,newCertificate:mod.newCertificate,
            stoppedAt:mod.stoppedAt,closedAt:mod.closedAt,voidedWaybills:mod.voidedWaybills,
        }));
}

/** 买家查询变更前后资料的聚合档案。 */
export function changeRecord(state:State,itemId:string,actor:Actor) {
    const item=find(state.items,itemId,'item');
    const order=find(state.orders,item.order,'order');
    if (actor.role==='merchant'&&order.merchant!==actor.id) {
        forbid('不能查询其他商家实物的变更档案');
    }
    if (actor.role!=='desk'&&actor.role!=='merchant') {
        forbid('变更档案只供柜台与商家查询');
    }
    const cases=Object.values(state.modifications)
        .filter(mod=>mod.item===itemId)
        .sort((a,b)=>a.createdAt-b.createdAt||compare(a.id,b.id))
        .map(mod=>assembleView(state,mod));
    return {
        item:{id:item.definition.id,status:item.status,revision:item.revision,custodian:item.custodian,
            seal:item.intake?.seal},
        order:{id:order.id,merchant:order.merchant,destination:order.destination},
        currentCertificate:item.certificate?state.certificates[item.certificate]:undefined,
        cases,
    };
}
