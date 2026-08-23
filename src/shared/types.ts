export type PositionStatus = 'current' | 'former' | 'potential';
export type PositionType = 'governing_board' | 'advisory_board' | 'advisor';
export type CompensationType = 'cash' | 'non_cash';
export type CompensationFrequency = 'one_time' | 'annual' | 'quarterly' | 'monthly' | 'per_meeting';
export type VestingScheduleType = 'immediate' | 'cliff_linear' | 'milestone' | 'custom';
export type VestingCadence = 'monthly' | 'quarterly' | 'annual' | 'one_time';
export type DocumentStatus = 'linked' | 'missing';
export type DeadlineType = 'board_meeting' | 'decision' | 'filing' | 'document' | 'review' | 'payment' | 'other';
/** Where a dated obligation came from: one you entered, or one already implied by the record. */
export type DeadlineSource = 'tracked' | 'decision' | 'term_end' | 'vesting_cliff' | 'vesting_end';
export type DeadlineUrgency = 'overdue' | 'due_soon' | 'upcoming';

export interface CompanyInput { name: string; business_summary?: string | null; sector?: string | null; website?: string | null; board_size?: number | null; other_board_members?: string | null; meeting_cadence?: string | null; notes?: string | null; }
export interface Company extends Required<Omit<CompanyInput, 'board_size'>> { id: number; board_size: number | null; created_at: string; updated_at: string; position_count?: number; }

export interface PositionInput { company_id: number; status: PositionStatus; position_type: PositionType; start_date?: string | null; end_date?: string | null; expected_decision_date?: string | null; notes?: string | null; }
export interface Position extends Omit<PositionInput, 'start_date' | 'end_date' | 'expected_decision_date' | 'notes'> { id: number; start_date: string | null; end_date: string | null; expected_decision_date: string | null; notes: string | null; created_at: string; updated_at: string; }

export interface InstrumentTypeInput { name: string; description?: string | null; }
export interface InstrumentType extends Required<InstrumentTypeInput> { id: number; created_at: string; }

export interface CompensationInput { position_id: number; type?: CompensationType; amount?: number | null; currency?: string | null; frequency?: CompensationFrequency | null; instrument_type_id?: number | null; quantity?: number | null; grant_price?: number | null; grant_date?: string | null; notes?: string | null; }
export interface Compensation { id: number; position_id: number; type: CompensationType; amount: number | null; currency: string | null; frequency: CompensationFrequency | null; instrument_type_id: number | null; instrument_type_name?: string | null; quantity: number | null; grant_price: number | null; grant_date: string | null; notes: string | null; created_at: string; updated_at: string; active_vesting_schedule?: VestingSchedule | null; vesting_summary?: VestingSummary; }

export interface VestingScheduleInput { compensation_id: number; schedule_type: VestingScheduleType; cliff_date?: string | null; vesting_start?: string | null; vesting_end?: string | null; duration_months?: number | string | null; cadence?: VestingCadence | null; notes?: string | null; }
export interface VestingSchedule extends Omit<VestingScheduleInput, 'cliff_date' | 'vesting_start' | 'vesting_end' | 'duration_months' | 'cadence' | 'notes'> { id: number; cliff_date: string | null; vesting_start: string | null; vesting_end: string | null; duration_months: number | null; /** vesting_end when the agreement states one, otherwise vesting_start plus the term. */ effective_vesting_end?: string | null; /** True when the end date above was worked out from the term rather than stated. */ vesting_end_is_derived?: boolean; cadence: VestingCadence | null; notes: string | null; created_at: string; updated_at: string; }

export interface VestingSummary { kind: 'percentage' | 'not_calculable'; percentage?: number; text: string; }
export interface DocumentInput { company_id: number; position_id?: number | null; compensation_id?: number | null; document_type: string; file_path?: string | null; file_name?: string | null; description?: string | null; document_date?: string | null; status: DocumentStatus; }
export interface Document extends Omit<DocumentInput, 'position_id' | 'compensation_id' | 'file_path' | 'file_name' | 'description' | 'document_date'> { id: number; position_id: number | null; compensation_id: number | null; file_path: string | null; file_name: string | null; description: string | null; document_date: string | null; created_at: string; updated_at: string; position_status?: PositionStatus | null; position_type?: PositionType | null; compensation_type?: CompensationType | null; compensation_quantity?: number | null; instrument_type_name?: string | null; }
/** A name this company used to be known by. Imports match on these as well as the current name. */
export interface CompanyAlias { id: number; company_id: number; name: string; source: 'rename' | 'manual'; created_at: string; }
export interface CompanyDetail extends Company { positions: Array<Position & { compensation: Compensation[] }>; documents: Document[]; aliases: CompanyAlias[]; }
export interface UpcomingVesting extends VestingSchedule { company_id: number; company_name: string; position_id: number; quantity: number | null; instrument_type_name: string | null; vesting_summary: VestingSummary; }
export interface MissingDocument extends Document { company_name: string; }

export interface DeadlineInput { company_id?: number | null; position_id?: number | null; title: string; deadline_type: DeadlineType; due_date: string; notes?: string | null; }
export interface Deadline extends Omit<DeadlineInput, 'company_id' | 'position_id' | 'notes'> { id: number; company_id: number | null; position_id: number | null; notes: string | null; completed_at: string | null; created_at: string; updated_at: string; }
/**
 * One dated obligation, whether you entered it or the record already implied it. Derived entries
 * have no id and cannot be edited or completed — you change the underlying position or schedule.
 */
export interface DeadlineItem { key: string; source: DeadlineSource; id: number | null; title: string; detail: string | null; due_date: string; company_id: number | null; company_name: string | null; position_id: number | null; deadline_type: DeadlineType | null; notes: string | null; completed_at: string | null; days_until: number; urgency: DeadlineUrgency; }
export interface DeadlineFilter { include_completed?: boolean; company_id?: number | null; }

export interface DashboardData { counts: Record<PositionStatus, number>; upcoming: Array<Position & { company_name: string }>; upcoming_vesting: UpcomingVesting[]; missing_documents: MissingDocument[]; deadlines: DeadlineItem[]; }
export interface DocumentOpenResult { ok: boolean; error?: string; }

/** A company profile field that can differ between the two companies being merged. */
export type MergeableCompanyField = 'name' | 'business_summary' | 'sector' | 'website' | 'board_size' | 'other_board_members' | 'meeting_cadence' | 'notes';
/** One field where the two companies disagree. Blank on either side is never a conflict — the non-blank value is kept automatically. */
export interface MergeFieldConflict { field: MergeableCompanyField; keep_value: string | null; other_value: string | null; }
/** Which side's value to keep for a conflicting field: the record kept after the merge, or the one being absorbed. */
export type MergeFieldResolution = 'keep' | 'other';
export type MergeSelections = Partial<Record<MergeableCompanyField, MergeFieldResolution>>;
export interface MergePreview {
  keep: Company;
  other: Company;
  conflicts: MergeFieldConflict[];
  moved_positions: number;
  moved_documents: number;
  moved_deadlines: number;
  moved_aliases: number;
}

export type ImportOperationKind = 'company' | 'company_fields' | 'position' | 'compensation' | 'vesting' | 'document' | 'instrument_type';
export type ImportOperationAction = 'create' | 'update' | 'conflict' | 'skip' | 'blocked';
export interface ImportChange { field: string; from: string | null; to: string; overwrite: boolean; }
export interface ImportOperation { key: string; kind: ImportOperationKind; action: ImportOperationAction; context: string; label: string; changes: ImportChange[]; reason: string; default_selected: boolean; selected: boolean; }
export interface ImportSource { label: string; tool: string | null; reference: string | null; notes: string | null; }
export interface ImportVestingNode { schedule_type: VestingScheduleType; cliff_date: string | null; vesting_start: string | null; vesting_end: string | null; duration_months: number | null; cadence: VestingCadence | null; notes: string | null; extracted_data_json: string | null; }
export interface ImportDocumentNode { document_type: string; status: DocumentStatus; file_path: string | null; file_name: string | null; description: string | null; document_date: string | null; extracted_data_json: string | null; }
export interface ImportCompensationNode { type: CompensationType; amount: number | null; currency: string | null; frequency: CompensationFrequency | null; instrument_type: string | null; quantity: number | null; grant_price: number | null; grant_date: string | null; notes: string | null; vesting: ImportVestingNode | null; documents: ImportDocumentNode[]; extracted_data_json: string | null; }
export interface ImportPositionNode { status: PositionStatus; position_type: PositionType; start_date: string | null; end_date: string | null; expected_decision_date: string | null; notes: string | null; extracted_data_json: string | null; compensation: ImportCompensationNode[]; documents: ImportDocumentNode[]; }
export interface ImportCompanyNode { name: string; fields: { business_summary: string | null; sector: string | null; website: string | null; board_size: number | null; other_board_members: string | null; meeting_cadence: string | null; notes: string | null }; extracted_data_json: string | null; positions: ImportPositionNode[]; documents: ImportDocumentNode[]; }
/** A non-blocking observation about how the file was read: a key renamed, or fields kept but untracked. */
export interface ImportNotice { path: string; message: string; kind: 'alias' | 'unmapped'; }
export interface ImportPayload { schema_version: number; generated_at: string | null; source: ImportSource; companies: ImportCompanyNode[]; warnings: ImportNotice[]; payload_json: string; }
export type ImportSelections = Record<string, boolean>;
export interface ImportPlan { schema_version: number; source: ImportSource; generated_at: string | null; operations: ImportOperation[]; counts: Record<ImportOperationAction, number>; selected_count: number; warnings: ImportNotice[]; batch_id?: number; }
export interface ImportBatch { id: number; source_label: string; source_tool: string | null; source_reference: string | null; source_notes: string | null; schema_version: number; generated_at: string | null; summary_json: string | null; imported_at: string; }
export interface ImportFileResult { file_path: string; file_name: string; contents: string; }

export interface BoardTrackerApi {
  dashboard: () => Promise<DashboardData>;
  companies: { list: (search?: string) => Promise<Company[]>; get: (id: number) => Promise<CompanyDetail | null>; create: (input: CompanyInput) => Promise<Company>; update: (id: number, input: CompanyInput) => Promise<Company>; delete: (id: number) => Promise<void>; copyResearchPrompt: (name: string, website?: string | null) => Promise<string>; addAlias: (id: number, name: string) => Promise<CompanyAlias>; deleteAlias: (aliasId: number) => Promise<void>; mergePreview: (keepId: number, otherId: number) => Promise<MergePreview>; merge: (keepId: number, otherId: number, selections: MergeSelections) => Promise<CompanyDetail>; };
  positions: { create: (input: PositionInput) => Promise<Position>; update: (id: number, input: PositionInput) => Promise<Position>; delete: (id: number) => Promise<void>; };
  compensation: { create: (input: CompensationInput) => Promise<Compensation>; update: (id: number, input: CompensationInput) => Promise<Compensation>; delete: (id: number) => Promise<void>; };
  instrumentTypes: { list: () => Promise<InstrumentType[]>; create: (input: InstrumentTypeInput) => Promise<InstrumentType>; update: (id: number, input: InstrumentTypeInput) => Promise<InstrumentType>; delete: (id: number) => Promise<void>; };
  vestingSchedules: { create: (input: VestingScheduleInput) => Promise<VestingSchedule>; update: (id: number, input: VestingScheduleInput) => Promise<VestingSchedule>; delete: (id: number) => Promise<void>; };
  documents: { create: (input: DocumentInput) => Promise<Document>; update: (id: number, input: DocumentInput) => Promise<Document>; delete: (id: number) => Promise<void>; pickFile: () => Promise<string | null>; open: (filePath: string) => Promise<DocumentOpenResult>; };
  deadlines: { list: (filter?: DeadlineFilter) => Promise<DeadlineItem[]>; create: (input: DeadlineInput) => Promise<Deadline>; update: (id: number, input: DeadlineInput) => Promise<Deadline>; delete: (id: number) => Promise<void>; setCompleted: (id: number, completed: boolean) => Promise<Deadline>; };
  importSeedData: () => Promise<{ inserted: number; skipped: number; already_imported: boolean }>;
  extractedImport: { pickFile: () => Promise<ImportFileResult | null>; preview: (contents: string, sourceLabel: string, selections?: ImportSelections) => Promise<ImportPlan>; commit: (contents: string, sourceLabel: string, selections?: ImportSelections) => Promise<ImportPlan>; batches: () => Promise<ImportBatch[]>; copyPrompt: () => Promise<string>; saveSchema: () => Promise<string | null>; };
}
