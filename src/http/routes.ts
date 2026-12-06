import { operations,orderHealth } from '../operations.js';
import { evidenceIndex } from '../orders/evidence.js';
import { reportCoverage } from '../lab/coverage.js';
import { acknowledgeBriefing,kinds,makeBriefing,merchantBriefings } from '../orders/briefing.js';
import { labLoad } from '../lab/workload.js';
import { dispatchProof,reviewShipments } from '../release/assurance.js';
import { openReturnNotice,completeReturn,pendingReturns } from '../orders/returns.js';
import { find,forbid,type Actor,type Role,type State } from '../model.js';
import { intake,listOrders,orderView,registerOrder } from '../orders/intake.js';
import { checkInventory,inventoryHistory,snapshotInventory } from '../orders/inventory.js';
import { flagIncident,collectIncidentSample,closeIncident,incidentList } from '../lab/incidents.js';
import { rejectPickup,confirmDelivery,carrierDesk } from '../release/delivery.js';
import { deskQueue,trace } from '../orders/trace.js';
import { assign,cancelAssignment,labOptions,overdueAssignments,registerLab,registerMerchant,
    registerPolicy,returnSample,submitSample } from '../lab/dispatch.js';
import { labDesk,submitReport } from '../lab/reports.js';
import { certificateView,issue,revoke } from '../release/certificate.js';
import { accept,dispatch,waybillView } from '../release/shipping.js';
import { auditRelease } from '../release/audit.js';
import { clearHold,suspend } from '../release/holds.js';
import {
    acceptModification, changeRecord, completeModification, createModification,
    handOffModification, listItemModifications, listStations, modificationView,
    registerStation, reviewModification, returnModification, stationWork, takeOverModification,
} from '../processing/modification.js';
import {
    applicationInput, completionInput, handoffInput, reviewInput, stationInput, takeoverInput,
} from '../processing/inputs.js';
import type { Journal } from '../store/journal.js';
import * as f from './fields.js';

interface Scope {
    state:State;
    actor:Actor;
    key:string;
    now:number;
    query:URLSearchParams;
    db:Journal;
    data:f.Input;
}
interface Route {
    method:'POST'|'GET';
    name:string;
    pattern:RegExp;
    roles:Role[];
    run:(r:Scope)=>unknown;
}

export const routes:Route[]=[
    {method:'POST',name:'merchant',pattern:/^\/merchants$/,roles:['desk'],
        run:({state,data})=>registerMerchant(state,{id:f.id(data.id),name:f.text(data.name,'商家名称'),
            allowed:f.list(data.allowed,f.material,1,5,'经营品类')})},
    {method:'POST',name:'policy',pattern:/^\/policies$/,roles:['desk'],
        run:({state,data})=>registerPolicy(state,f.policy(data))},
    {method:'POST',name:'lab',pattern:/^\/labs$/,roles:['desk'],
        run:({state,data})=>registerLab(state,f.lab(data))},
    {method:'POST',name:'order',pattern:/^\/orders$/,roles:['merchant'],
        run:({state,data,actor,now})=>registerOrder(state,{id:f.id(data.id),destination:f.id(data.destination),
            policy:f.id(data.policy),items:f.list(data.items,f.piece,1,30,'送检实物')},actor,now)},
    {method:'POST',name:'arrive',pattern:/^\/items\/([^/]+)\/receive$/,roles:['desk'],
        run:({state,data,actor,now,key})=>intake(state,key,f.revision(data.expected),{
            label:f.text(data.label,'标签',80),seal:f.id(data.seal),appearance:f.text(data.appearance,'外观',180),
            weightMg:f.mg(data.weightMg),photos:f.photos(data.photos)},actor,now)},
    {method:'POST',name:'assign',pattern:/^\/items\/([^/]+)\/assign$/,roles:['desk'],
        run:({state,data,now,key})=>assign(state,key,f.revision(data.expected),f.id(data.id),now)},
    {method:'POST',name:'cancel_assignment',pattern:/^\/assignments\/([^/]+)\/cancel$/,roles:['desk'],
        run:({state,data,now,key})=>cancelAssignment(state,key,f.revision(data.expected),now)},
    {method:'POST',name:'send_sample',pattern:/^\/assignments\/([^/]+)\/sample$/,roles:['desk'],
        run:({state,actor,data,now,key})=>submitSample(state,key,f.revision(data.expected),f.id(data.seal),
            f.photos(data.photos),actor,now)},
    {method:'POST',name:'report',pattern:/^\/assignments\/([^/]+)\/report$/,roles:['lab'],
        run:({state,actor,data,now,key})=>submitReport(state,key,f.revision(data.expected),{
            id:f.id(data.id),seal:f.id(data.seal),measuredMg:f.mg(data.measuredMg),
            identifiedMaterial:f.material(data.identifiedMaterial),findings:f.list(data.findings,f.finding,1,4,'检查项'),
        },actor,now)},
    {method:'POST',name:'lab_return',pattern:/^\/assignments\/([^/]+)\/return$/,roles:['lab'],
        run:({state,actor,data,now,key})=>returnSample(state,key,f.revision(data.expected),f.id(data.seal),
            f.photos(data.photos),actor,now)},
    {method:'POST',name:'certificate',pattern:/^\/items\/([^/]+)\/certificate$/,roles:['desk'],
        run:({state,data,actor,now,key})=>issue(state,key,f.revision(data.expected),f.id(data.id),f.id(data.report),actor,now)},
    {method:'POST',name:'revoke',pattern:/^\/certificates\/([^/]+)\/revoke$/,roles:['desk'],
        run:({state,data,now,key})=>revoke(state,key,f.revision(data.expected),f.text(data.reason,'撤证理由'),now)},
    {method:'POST',name:'hold',pattern:/^\/items\/([^/]+)\/holds$/,roles:['desk'],
        run:({state,data,actor,now,key})=>suspend(state,key,f.revision(data.expected),f.id(data.id),f.text(data.reason,'冻结理由'),actor,now)},
    {method:'POST',name:'clear_hold',pattern:/^\/holds\/([^/]+)\/resolve$/,roles:['desk'],
        run:({state,data,now,key})=>clearHold(state,key,f.revision(data.expected),f.text(data.resolution,'复核结果'),now)},
    {method:'POST',name:'dispatch',pattern:/^\/waybills$/,roles:['desk'],
        run:({state,data,actor,now})=>dispatch(state,f.id(data.id),f.id(data.carrier),f.list(data.items,value=>{
            const row=f.object(value);
            return {item:f.id(row.item),expected:f.revision(row.expected),seal:f.id(row.seal),photos:f.photos(row.photos)};
        },1,30,'发运实物'),actor,now)},
    {method:'POST',name:'accept',pattern:/^\/waybills\/([^/]+)\/accept$/,roles:['carrier'],
        run:({state,data,actor,now,key})=>accept(state,key,f.list(data.seals,f.id,1,30,'封条'),actor,now)},
    {method:'POST',name:'return_notice',pattern:/^\/items\/([^/]+)\/return-notice$/,roles:['desk'],
        run:({state,data,actor,now,key})=>openReturnNotice(state,key,f.revision(data.expected),f.id(data.id),
            f.id(data.seal),f.photos(data.photos),f.text(data.cause,'退回理由'),actor,now)},
    {method:'POST',name:'return_accept',pattern:/^\/returns\/([^/]+)\/accept$/,roles:['merchant'],
        run:({state,data,actor,now,key})=>completeReturn(state,key,f.revision(data.expected),
            f.id(data.seal),f.photos(data.photos),actor,now)},
    {method:'GET',name:'pending_returns',pattern:/^\/returns$/,roles:['desk','merchant'],
        run:({state,actor,query})=>pendingReturns(state,actor,query.get('history')==='1')},
    {method:'GET',name:'proof',pattern:/^\/waybills\/([^/]+)\/proof$/,roles:['desk','carrier'],
        run:({state,actor,key})=>dispatchProof(state,key,actor)},
    {method:'GET',name:'shipments_review',pattern:/^\/desk\/shipments$/,roles:['desk'],
        run:({state,query})=>reviewShipments(state,f.minute(Number(query.get('from'))),f.minute(Number(query.get('to'))))},
    {method:'GET',name:'lab_load',pattern:/^\/labs\/([^/]+)\/load$/,roles:['desk','lab'],
        run:({state,key,actor,query,now})=>{
            if(actor.role==='lab'&&actor.id!==key) {
                forbid('机构只能读取自己的营业情况');
            }
            return labLoad(state,key,f.minute(Number(query.get('from'))),f.minute(Number(query.get('to'))),now);
        }},
    {method:'POST',name:'lab_incident',pattern:/^\/assignments\/([^/]+)\/incident$/,roles:['lab'],
        run:({state,data,now,key,actor})=>flagIncident(state,key,f.revision(data.expected),{
            id:f.id(data.id),category:f.choose(data.category,['label','seal','damage','facility'] as const,'异常类型'),
            reason:f.text(data.reason,'异常说明'),photos:f.photos(data.photos)},actor,now)},
    {method:'POST',name:'incident_return',pattern:/^\/incidents\/([^/]+)\/return$/,roles:['lab'],
        run:({state,data,now,key,actor})=>collectIncidentSample(state,key,f.revision(data.expected),
            f.id(data.seal),f.photos(data.photos),actor,now)},
    {method:'POST',name:'incident_close',pattern:/^\/incidents\/([^/]+)\/close$/,roles:['desk'],
        run:({state,data,now,key})=>closeIncident(state,key,f.revision(data.expected),
            f.choose(data.outcome,['reassign','return'] as const,'处置'),f.text(data.note,'处置说明'),now)},
    {method:'POST',name:'inventory',pattern:/^\/desk\/inventory$/,roles:['desk'],
        run:({state,data,now,actor})=>checkInventory(state,f.id(data.id),
            f.list(data.expected,value=>{
                const row=f.object(value);
                return {seal:f.id(row.seal),revision:f.revision(row.revision)};
            },0,2000,'预期库存'),f.list(data.scans,value=>{
                const row=f.object(value);
                return {seal:f.id(row.seal),photos:f.photos(row.photos)};
            },0,2000,'盘点封条'),data.suspendMissing===true,actor,now)},
    {method:'POST',name:'pickup_rejected',pattern:/^\/waybills\/([^/]+)\/reject$/,roles:['carrier'],
        run:({state,data,now,actor,key})=>rejectPickup(state,key,f.list(data.items,value=>{
            const row=f.object(value);
            return {item:f.id(row.item),seal:f.id(row.seal),expected:f.revision(row.expected),photos:f.photos(row.photos)};
        },1,30,'退交封条'),f.text(data.reason,'拒收说明'),actor,now)},
    {method:'POST',name:'delivered',pattern:/^\/waybills\/([^/]+)\/deliver$/,roles:['carrier'],
        run:({state,data,now,actor,key})=>confirmDelivery(state,key,{id:f.id(data.id),recipient:f.id(data.recipient),
            seals:f.list(data.seals,f.id,1,30,'送达扫描')},actor,now)},
    {method:'GET',name:'incidents',pattern:/^\/incidents$/,roles:['desk','lab'],
        run:({state,actor,query})=>incidentList(state,query.has('status')?f.choose(query.get('status'),
            ['reported','returned','closed'] as const,'异常状态'):undefined,actor)},
    {method:'GET',name:'inventory_snapshot',pattern:/^\/desk\/inventory$/,roles:['desk'],
        run:({state})=>snapshotInventory(state)},
    {method:'GET',name:'inventory_history',pattern:/^\/desk\/inventory\/([^/]+)$/,roles:['desk'],
        run:({state,key})=>inventoryHistory(state,key)},
    {method:'GET',name:'carrier_work',pattern:/^\/carrier\/work$/,roles:['carrier'],
        run:({state,actor,query})=>carrierDesk(state,actor,query.has('after')?f.id(query.get('after')):undefined,
            f.queryNumber(query.get('limit'),'运单数',20,1,100))},
    {method:'POST',name:'notify',pattern:/^\/items\/([^/]+)\/briefings$/,roles:['desk'],
        run:({state,actor,data,key,now})=>makeBriefing(state,key,f.choose(data.kind,kinds,'通知类型'),f.id(data.id),actor,now)},
    {method:'POST',name:'notify_ack',pattern:/^\/briefings\/([^/]+)\/ack$/,roles:['merchant'],
        run:({state,actor,data,key,now})=>acknowledgeBriefing(state,key,actor,f.text(data.note,'签收说明'),now)},
    {method:'GET',name:'briefing_inbox',pattern:/^\/briefings$/,roles:['desk','merchant'],
        run:({state,actor,query,now})=>merchantBriefings(state,actor,query.has('after')?f.id(query.get('after')):undefined,
            f.queryNumber(query.get('limit'),'通知数',30,1,100),query.get('pending')==='1',now)},
    {method:'GET',name:'evidence_index',pattern:/^\/items\/([^/]+)\/evidence$/,roles:['desk','merchant','lab'],
        run:({state,actor,key})=>evidenceIndex(state,key,actor)},
    {method:'GET',name:'coverage',pattern:/^\/desk\/report-coverage$/,roles:['desk'],
        run:({state,query})=>reportCoverage(state,f.minute(Number(query.get('from'))),f.minute(Number(query.get('to'))),
            query.has('lab')?f.id(query.get('lab')):undefined)},
    {method:'GET',name:'operations',pattern:/^\/desk\/operations$/,roles:['desk'],
        run:({state,now,query})=>operations(state,now,query.has('after')?f.id(query.get('after')):undefined,
            f.queryNumber(query.get('limit'),'订单数',30,1,100))},
    {method:'GET',name:'order_health',pattern:/^\/desk\/orders\/([^/]+)\/status$/,roles:['desk'],
        run:({state,now,key})=>orderHealth(state,key,now)},
    {method:'GET',name:'orders',pattern:/^\/orders$/,roles:['merchant','desk'],
        run:({state,actor,query})=>listOrders(state,actor,query.has('after')?f.id(query.get('after')):undefined,
            f.queryNumber(query.get('limit'),'记录数',20,1,100))},
    {method:'GET',name:'order_view',pattern:/^\/orders\/([^/]+)$/,roles:['merchant','desk'],
        run:({state,key,actor})=>orderView(state,key,actor)},
    {method:'GET',name:'item_trace',pattern:/^\/items\/([^/]+)$/,roles:['desk','merchant','lab','carrier'],
        run:({state,key,actor})=>trace(state,key,actor)},
    {method:'GET',name:'lab_options',pattern:/^\/items\/([^/]+)\/labs$/,roles:['desk'],
        run:({state,key,now})=>labOptions(state,find(state.items,key,'item'),now)},
    {method:'GET',name:'lab_desk',pattern:/^\/labs\/([^/]+)\/work$/,roles:['lab','desk'],
        run:({state,key,actor,now,query})=>{
            if(actor.role==='lab'&&actor.id!==key) {
                forbid('机构只能查看自己的任务');
            }
            return labDesk(state,key,now,query.get('history')==='1');
        }},
    {method:'GET',name:'certificate_view',pattern:/^\/certificates\/([^/]+)$/,roles:['merchant','desk','lab','carrier'],
        run:({state,key,actor})=>certificateView(state,key,actor)},
    {method:'GET',name:'waybill_view',pattern:/^\/waybills\/([^/]+)$/,roles:['desk','carrier'],
        run:({state,key,actor})=>waybillView(state,key,actor)},
    {method:'GET',name:'queue',pattern:/^\/desk\/queue$/,roles:['desk'],
        run:({state,actor,now,query})=>deskQueue(state,actor,now,query.get('stage')??undefined)},
    {method:'GET',name:'overdue',pattern:/^\/desk\/overdue$/,roles:['desk'],
        run:({state,now})=>overdueAssignments(state,now)},
    {method:'GET',name:'reconcile',pattern:/^\/desk\/reconcile$/,roles:['desk'],
        run:({state})=>auditRelease(state)},
    {method:'GET',name:'history',pattern:/^\/desk\/history$/,roles:['desk'],
        run:({db,query})=>db.activity(query.has('subject')?f.id(query.get('subject')):undefined,
            f.queryNumber(query.get('after'),'开始版本',0,0,Number.MAX_SAFE_INTEGER),
            f.queryNumber(query.get('limit'),'记录数',30,1,100))},
    {method:'GET',name:'ledger',pattern:/^\/desk\/check-ledger$/,roles:['desk'],
        run:({db})=>db.check()},

    /* ------------------------- 发货前改圈口加工续办 ------------------------- */
    {method:'POST',name:'proc_register_station',pattern:/^\/stations$/,roles:['desk'],
        run:({state,data,actor,now})=>registerStation(state,stationInput(data),actor,now)},
    {method:'GET',name:'proc_list_stations',pattern:/^\/stations$/,roles:['desk','merchant'],
        run:({state})=>({stations:listStations(state)})},
    {method:'GET',name:'proc_station_work',pattern:/^\/stations\/([^/]+)\/work$/,roles:['station','desk','lab'],
        run:({state,key,actor,now,query})=>stationWork(state,key,actor,now,query.get('history')==='1')},
    {method:'POST',name:'proc_create_modification',pattern:/^\/items\/([^/]+)\/modifications$/,roles:['merchant','desk'],
        run:({state,key,data,actor,now})=>createModification(state,key,f.revision(data.expected),
            applicationInput(data,now),actor,now)},
    {method:'POST',name:'proc_create_modification_top',pattern:/^\/modifications$/,roles:['merchant','desk'],
        run:({state,data,actor,now})=>createModification(state,f.id(data.item),f.revision(data.expected),
            applicationInput(data,now),actor,now)},
    {method:'GET',name:'proc_list_modifications',pattern:/^\/items\/([^/]+)\/modifications$/,roles:['desk','merchant'],
        run:({state,key,actor})=>({modifications:listItemModifications(state,key,actor)})},
    {method:'GET',name:'proc_change_record',pattern:/^\/items\/([^/]+)\/change-record$/,roles:['desk','merchant'],
        run:({state,key,actor})=>changeRecord(state,key,actor)},
    {method:'GET',name:'proc_modification_view',pattern:/^\/modifications\/([^/]+)$/,roles:['desk','merchant','station'],
        run:({state,key,actor})=>modificationView(state,key,actor)},
    {method:'POST',name:'proc_accept_modification',pattern:/^\/modifications\/([^/]+)\/accept$/,roles:['desk'],
        run:({state,key,data,actor,now})=>acceptModification(state,key,f.revision(data.expected),actor,now)},
    {method:'POST',name:'proc_handoff_modification',pattern:/^\/modifications\/([^/]+)\/handoff$/,roles:['desk'],
        run:({state,key,data,actor,now})=>handOffModification(state,key,f.revision(data.expected),
            handoffInput(data),actor,now)},
    {method:'POST',name:'proc_takeover_modification',pattern:/^\/modifications\/([^/]+)\/takeover$/,roles:['station','lab'],
        run:({state,key,data,actor,now})=>{
            const input=takeoverInput(data);
            return takeOverModification(state,key,f.revision(data.expected),input.photos,actor,now);
        }},
    {method:'POST',name:'proc_complete_modification',pattern:/^\/modifications\/([^/]+)\/complete$/,roles:['station','lab'],
        run:({state,key,data,actor,now})=>completeModification(state,key,f.revision(data.expected),
            completionInput(data),actor,now)},
    {method:'POST',name:'proc_return_modification',pattern:/^\/modifications\/([^/]+)\/return$/,roles:['station','lab'],
        run:({state,key,data,actor,now})=>returnModification(state,key,f.revision(data.expected),
            f.id(data.seal),f.photos(data.photos),actor,now)},
    {method:'POST',name:'proc_review_modification',pattern:/^\/modifications\/([^/]+)\/review$/,roles:['desk'],
        run:({state,key,data,actor,now})=>reviewModification(state,key,f.revision(data.expected),
            reviewInput(data),actor,now)},
];

// 同一加工链路的备用入口命名（resizes / alterations / workstations），指向完全相同的办理规则。
for (const route of routes.filter(route=>route.name.startsWith('proc_'))) {
    for (const family of ['resizes','alterations'] as const) {
        const source=route.pattern.source.replace('modifications',family);
        if (source===route.pattern.source) {
            continue;
        }
        routes.push({...route,name:route.name+'_alias_'+family,pattern:new RegExp(source)});
    }
    if (route.name==='proc_register_station'||route.name==='proc_list_stations') {
        routes.push({...route,name:route.name+'_alias_workstations',pattern:/^\/workstations$/});
    }
    if (route.name==='proc_station_work') {
        routes.push({...route,name:route.name+'_alias_workstation_work',pattern:/^\/workstations\/([^/]+)\/work$/});
    }
}

// 动作动词的常见等价命名（handover/take/finish/recheck 等），仍指向同一办理规则。
const verbSynonyms:Record<string,string[]>={
    accept:[],
    handoff:['handover','send'],
    takeover:['take','claim','receive'],
    complete:['finish','report-work'],
    return:['back','return-to-desk'],
    review:['recheck','verify'],
};
const actionRoutes=routes.filter(route=>/^proc_(accept|handoff|takeover|complete|return|review)_modification$/.test(route.name));
for (const route of actionRoutes) {
    for (const family of ['modifications','resizes','alterations'] as const) {
        for (const [verb,synonyms] of Object.entries(verbSynonyms)) {
            const marker='/'+verb+'$';
            if (!route.pattern.source.endsWith(marker)) {
                continue;
            }
            for (const synonym of synonyms) {
                const source=route.pattern.source
                    .replace(marker,()=>'/'+synonym+'$')
                    .replace('modifications',family);
                routes.push({...route,name:route.name+'_verb_'+family+'_'+synonym,pattern:new RegExp(source)});
            }
        }
    }
}
