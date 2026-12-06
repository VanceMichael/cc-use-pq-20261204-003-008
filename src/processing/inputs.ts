import * as f from '../http/fields.js';
import {
    conclusionKeys, invalid, stationActions,
    type BuyerConfirmation, type ConclusionConfirmation, type ScopeAction, type StationAction,
} from '../model.js';

function optText(value:unknown,label:string,max:number):string|undefined {
    if (value===undefined) {
        return undefined;
    }
    return f.text(value,label,max);
}

export function stationInput(data:f.Input) {
    return {
        id:f.id(data.id),
        name:f.text(data.name,'工位名称',80),
        actions:f.list(data.actions,value=>f.choose(value,stationActions,'工位授权动作'),1,6,'授权动作'),
        materials:data.materials===undefined
            ? (['jade','crystal','pearl','gold','silver'] as const).map(value=>value)
            : f.list(data.materials,f.material,1,5,'工位材料'),
        limit:f.integer(data.limit,'工位容量',1,200),
    };
}

/** 买家确认可以是嵌套 buyer 对象，也接受扁平字段，方便不同客户端调用。 */
export function buyerConfirmation(data:f.Input,now:number):BuyerConfirmation {
    const nested=data.buyer&&typeof data.buyer==='object'&&!Array.isArray(data.buyer)
        ? data.buyer as f.Input
        : undefined;
    const byValue=nested?.by??data.buyerName??data.buyer;
    const atValue=nested?.at??data.buyerConfirmedAt??data.confirmedAt;
    if (byValue===undefined||atValue===undefined) {
        invalid('buyer_confirmation_required','加工申请必须携带经买家确认的确认人与确认时间');
    }
    const by=f.text(byValue,'买家确认人',80);
    const at=f.minute(atValue);
    if (at>now) {
        invalid('buyer_confirmation_time','买家确认时间不能晚于当前业务时间');
    }
    return {
        by, at,
        ref:optText(nested?.ref??data.buyerRef,'买家确认凭据',120),
        note:optText(nested?.note??data.buyerNote,'买家确认说明',300),
    };
}

export function scopeAction(value:unknown):ScopeAction {
    const row=f.object(value);
    return {
        action:f.choose(row.action,stationActions,'约定加工动作'),
        detail:f.text(row.detail,'约定加工范围说明',200),
        target:optText(row.target,'目标圈口或规格',40),
    };
}

export function applicationInput(data:f.Input,now:number) {
    return {
        id:f.id(data.id),
        station:f.id(data.station),
        buyer:buyerConfirmation(data,now),
        scope:f.list(data.scope,scopeAction,1,6,'约定加工范围'),
        reason:optText(data.reason,'加工原因',300),
    };
}

export function handoffInput(data:f.Input) {
    return {
        seal:f.id(data.seal),
        actions:f.list(data.actions,value=>f.choose(value,stationActions,'允许动作'),1,6,'可做动作'),
        photos:f.photos(data.photos),
    };
}

export function takeoverInput(data:f.Input) {
    return {photos:data.photos===undefined?undefined:f.photos(data.photos)};
}

export function completionInput(data:f.Input) {
    const results=f.list(data.results,value=>{
        const row=f.object(value);
        if (typeof row.done!=='boolean') {
            invalid('completion_done','每项完工登记必须声明是否按申请完成');
        }
        return {
            action:f.choose(row.action,stationActions,'完工动作'),
            done:row.done,
            result:f.text(row.result,'完工情况说明',500),
            photos:f.photos(row.photos),
            measuredMg:row.measuredMg===undefined?undefined:f.mg(row.measuredMg),
        };
    },1,6,'完工登记');
    return {
        results,
        note:optText(data.note,'完工备注',500),
        photos:data.photos===undefined?[]:f.photos(data.photos),
    };
}

export function reviewInput(data:f.Input) {
    const confirmations:ConclusionConfirmation[]=data.confirmations===undefined?[]:f.list(data.confirmations,value=>{
        const row=f.object(value);
        if (typeof row.pass!=='boolean') {
            invalid('confirmation_pass','每条结论确认必须给出是否成立');
        }
        return {
            key:f.choose(row.key,conclusionKeys,'结论维度'),
            pass:row.pass,
            result:f.text(row.result,'复验确认依据',500),
            photos:f.photos(row.photos),
            measuredMg:row.measuredMg===undefined?undefined:f.mg(row.measuredMg),
        };
    },0,12,'结论复验确认');
    return {
        decision:f.choose(data.decision,['approve','reject'] as const,'复验决定'),
        note:f.text(data.note,'柜台复验意见',500),
        photos:data.photos===undefined?[]:f.photos(data.photos),
        confirmations,
        recheckReport:data.recheckReport===undefined?undefined:f.id(data.recheckReport),
        certificateId:data.certificateId===undefined?undefined:f.id(data.certificateId),
    };
}
