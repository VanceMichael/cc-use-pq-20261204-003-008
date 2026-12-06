export type Role = 'merchant' | 'desk' | 'lab' | 'carrier' | 'station';
export type Material = 'jade' | 'crystal' | 'pearl' | 'gold' | 'silver';
export type Check = 'identity' | 'material' | 'weight' | 'appearance';
export type ItemStatus = 'expected' | 'received' | 'assigned' | 'inspected' | 'certified' | 'held' | 'shipped' | 'returned'
    | 'processing' | 'recheck';
/** 授权工位可执行的少量加工动作；与可能失去依据的旧结论维度对应。 */
export type StationAction = 'resize' | 'add_shim' | 'replace_part' | 'engrave' | 'reset_stones' | 'polish';
/** 旧检查结论维度：四类必检项 plus 戒指特有的刻印、镶石完好。 */
export type ConclusionKey = Check | 'engraving' | 'stone_setting';
export type ModState = 'applied' | 'accepted' | 'handed' | 'working' | 'completed' | 'reviewing'
    | 'approved' | 'rejected';
export type ConclusionStatus = 'retained' | 'lost_basis' | 'reconfirmed';
export interface Actor { role: Role; id: string }
export interface Window { start: number; end: number }
export interface Policy {
    id: string;
    required: Check[];
    toleranceMg: number;
    evidencePerFinding: number;
    deadlineMinutes: number;
}
export interface Merchant { id: string; name: string; allowed: Material[] }
export interface Lab {
    id: string;
    group: string;
    materials: Material[];
    checks: Check[];
    windows: Window[];
    limit: number;
    excludedMerchants: string[];
}
export interface Declared {
    id: string;
    label: string;
    material: Material;
    weightMg: number;
    appearance: string;
}
export interface Order {
    id: string;
    merchant: string;
    destination: string;
    policy: Policy;
    items: string[];
    openedAt: number;
}
export interface Photo { id: string; digest: string; caption: string }
export interface Intake {
    seal: string;
    label: string;
    weightMg: number;
    appearance: string;
    photos: Photo[];
    at: number;
    by: string;
}
export interface Handoff {
    from: string;
    to: string;
    seal: string;
    photos: Photo[];
    by: string;
    at: number;
    purpose: 'received' | 'submitted' | 'lab_return' | 'released' | 'return' | 'carrier_return' | 'abort_return'
        | 'processing_send' | 'processing_return' | 'waybill_void';
}
export interface Item {
    definition: Declared;
    order: string;
    status: ItemStatus;
    revision: number;
    intake?: Intake;
    custodian?: string;
    transfers: Handoff[];
    assignments: string[];
    reports: string[];
    certificate?: string;
    issue?: string;
}
export interface Assignment {
    id: string;
    item: string;
    lab: string;
    openedAt: number;
    due: number;
    state: 'created' | 'working' | 'completed' | 'cancelled';
    reported?: string;
    closedAt?: number;
}
export interface Finding {
    check: Check;
    outcome: 'pass' | 'fail' | 'uncertain';
    result: string;
    photos: Photo[];
}
export interface Report {
    id: string;
    item: string;
    assignment: string;
    lab: string;
    seal: string;
    measuredMg: number;
    identifiedMaterial: Material;
    findings: Finding[];
    at: number;
    conforms: boolean;
    reasons: string[];
}
export interface Certificate {
    id: string;
    item: string;
    order: string;
    serial: string;
    report: string;
    policy: string;
    material: Material;
    weightMg: number;
    evidenceDigest: string;
    issuedAt: number;
    issuedBy: string;
    revokedAt?: number;
    revokeReason?: string;
    /** 加工续办证书：说明它承接哪份旧证、哪些旧结论保留/重新确认、是否重新检测。 */
    continuation?: ContinuationRef;
}
export interface ContinuationRef {
    modification: string;
    basedOn: string;
    method: 'retest' | 'evidence';
    retained: ConclusionKey[];
    reconfirmed: ConclusionKey[];
    retested: boolean;
}
export interface Waybill {
    id: string;
    carrier: string;
    items: string[];
    certificates: string[];
    seals: string[];
    destination: string;
    at: number;
    acceptedAt?: number;
    acceptedBy?: string;
    rejectedAt?: number;
    rejection?: string;
    /** 因实物进入加工而作废的待取运单：承运人不得再领取。 */
    voidedAt?: number;
    voidReason?: string;
    voidedBy?: string;
}
export interface Hold {
    id: string;
    item: string;
    openedAt: number;
    reason: string;
    openedBy: string;
    resolvedAt?: number;
    resolution?: string;
}
export interface Incident {
    id: string;
    item: string;
    assignment: string;
    observedAt: number;
    by: string;
    category: 'label' | 'seal' | 'damage' | 'facility';
    reason: string;
    photos: Photo[];
    state: 'reported' | 'returned' | 'closed';
    returnedAt?: number;
    closedAt?: number;
    resolution?: string;
}
export interface InventoryCheck {
    id: string;
    at: number;
    by: string;
    expected: string[];
    scans: {seal:string; item?:string; photos:Photo[]}[];
    missing: string[];
    unexpected: string[];
    marked: string[];
}
export interface DeliveryReceipt {
    id: string;
    waybill: string;
    carrier: string;
    recipient: string;
    at: number;
    items: {item:string; seal:string; certificate:string}[];
}
/** 授权加工工位：登记可做的动作范围与并发容量。 */
export interface Station {
    id: string;
    name: string;
    actions: StationAction[];
    materials: Material[];
    limit: number;
    registeredAt: number;
    registeredBy: string;
}
/** 买家确认记录：申请必须携带可核对的买家确认事实。 */
export interface BuyerConfirmation {
    by: string;
    at: number;
    ref?: string;
    note?: string;
}
export interface ScopeAction {
    action: StationAction;
    detail: string;
    target?: string;
}
export interface ActionCompletion {
    action: StationAction;
    done: boolean;
    result: string;
    photos: Photo[];
    measuredMg?: number;
}
/** 旧检查结论在加工后的适用状态。 */
export interface ConclusionApplicability {
    key: ConclusionKey;
    check?: Check;
    oldOutcome?: 'pass' | 'fail' | 'uncertain';
    oldReport?: string;
    status: ConclusionStatus;
    reason?: string;
    basis?: string;
}
export interface ModificationHandoff {
    seal: string;
    /** 交到工位时实际允许执行的动作（不得超出申请约定范围）。 */
    actions: StationAction[];
    photos: Photo[];
    by: string;
    at: number;
}
export interface ModificationCompletion {
    at: number;
    by: string;
    results: ActionCompletion[];
    photos: Photo[];
    note?: string;
    /** 全部约定动作是否都按申请完成。 */
    complete: boolean;
}
export interface ConclusionConfirmation {
    key: ConclusionKey;
    pass: boolean;
    result: string;
    photos: Photo[];
    measuredMg?: number;
}
export interface ModificationReview {
    at: number;
    by: string;
    decision: 'approve' | 'reject';
    note: string;
    photos: Photo[];
    confirmations: ConclusionConfirmation[];
    recheckReport?: string;
}
/** 改圈口等发货前少量加工的申请—交接—加工—复验—续办全链路。 */
export interface Modification {
    id: string;
    item: string;
    order: string;
    merchant: string;
    station: string;
    buyer: BuyerConfirmation;
    reason?: string;
    scope: ScopeAction[];
    state: ModState;
    createdAt: number;
    createdBy: string;
    /** 受理时锁定的加工前成品证书，受理即停止其适用。 */
    oldCertificate?: string;
    acceptedAt?: number;
    acceptedBy?: string;
    stoppedAt?: number;
    handoff?: ModificationHandoff;
    takenOverAt?: number;
    takenOverBy?: string;
    takeoverPhotos?: Photo[];
    completion?: ModificationCompletion;
    conclusions: ConclusionApplicability[];
    lostKeys: ConclusionKey[];
    retainedKeys: ConclusionKey[];
    returnedAt?: number;
    returnedBy?: string;
    retested: boolean;
    recheckReport?: string;
    review?: ModificationReview;
    closedAt?: number;
    newCertificate?: string;
    /** 因本加工作废的待取运单。 */
    voidedWaybills: string[];
}
export interface State {
    policies: Record<string, Policy>;
    merchants: Record<string, Merchant>;
    labs: Record<string, Lab>;
    stations: Record<string, Station>;
    orders: Record<string, Order>;
    items: Record<string, Item>;
    assignments: Record<string, Assignment>;
    reports: Record<string, Report>;
    certificates: Record<string, Certificate>;
    waybills: Record<string, Waybill>;
    holds: Record<string, Hold>;
    seals: Record<string, string>;
    incidents: Record<string, Incident>;
    inventory: Record<string, InventoryCheck>;
    deliveries: Record<string, DeliveryReceipt>;
    modifications: Record<string, Modification>;
    returns: Record<string, import('./orders/returns.js').ReturnNotice>;
    briefings: Record<string, import('./orders/briefing.js').Briefing>;

}
export const checks: Check[] = ['identity','material','weight','appearance'];
export const materials: Material[] = ['jade','crystal','pearl','gold','silver'];
export const stationActions: StationAction[] = ['resize','add_shim','replace_part','engrave','reset_stones','polish'];
export const conclusionKeys: ConclusionKey[] = ['identity','material','weight','appearance','engraving','stone_setting'];
export const stationActionLabels: Record<StationAction,string> = {
    resize: '改圈口', add_shim: '增加垫片', replace_part: '替换零件',
    engrave: '刻印改动', reset_stones: '重新镶石', polish: '抛光修整',
};
/** 动作实际发生后会失去适用依据的旧结论维度（约定范围风险映射）。 */
export const actionImpact: Record<StationAction, ConclusionKey[]> = {
    resize: ['weight','appearance'],
    add_shim: ['weight'],
    replace_part: ['weight','material'],
    engrave: ['engraving','appearance'],
    reset_stones: ['stone_setting','appearance'],
    polish: ['appearance'],
};
export const openModificationStates: ModState[] = ['applied','accepted','handed','working','completed','reviewing'];

export function initial(): State {
    return {policies:{},merchants:{},labs:{},stations:{},orders:{},items:{},assignments:{},
        reports:{},certificates:{},waybills:{},holds:{},seals:{},incidents:{},inventory:{},deliveries:{},
        modifications:{},returns:{},briefings:{}};
}

export class DeskError extends Error {
    constructor(readonly status:number, readonly code:string, message:string) {
        super(message);
    }
}

export function invalid(code:string,message:string):never {
    throw new DeskError(422,code,message);
}

export function conflict(code:string,message:string):never {
    throw new DeskError(409,code,message);
}

export function forbid(message:string):never {
    throw new DeskError(403,'forbidden',message);
}

export function notFound(kind:string,id:string):never {
    throw new DeskError(404,'missing_'+kind,'找不到对应资料 '+id);
}

export function find<T>(map:Record<string,T>, id:string, kind:string):T {
    return Object.hasOwn(map,id) ? map[id] : notFound(kind,id);
}

export function save<T>(map:Record<string,T>,id:string,value:T):T {
    if (Object.hasOwn(map,id)) {
        conflict('existing_id','编号已经使用：'+id);
    }
    map[id]=value;
    return value;
}

export function assertVersion(actual:number,expected:number) {
    if (actual!==expected) {
        conflict('stale_version','物件已更新，请重新读取进度');
    }
}

export function distinct<T>(rows:T[],code:string,text:string):T[] {
    if (new Set(rows).size!==rows.length) {
        invalid(code,text);
    }
    return rows;
}

export function within(window:Window,at:number) {
    return window.start<=at && at<window.end;
}

export function compare(a:string,b:string){ return a<b?-1:a>b?1:0; }

export interface Clock { now():number }
export const runtimeClock:Clock={now:()=>Math.floor(Date.now()/60000)};
