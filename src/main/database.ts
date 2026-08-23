import Database from 'better-sqlite3';
import { commitImport, previewImport } from './importer';
import { parseImportFile } from './import-schema';
import { runMigrations } from './migrations';
import { calculateVestingSummary, withEffectiveEnd } from './vesting';
import { buildDeadlineItems, today, type DeadlineRow } from '../shared/deadlines';
import { positiveId, validateCompensation, validateCompany, validateDeadline, validateDocument, validateInstrumentType, validatePosition, validateVestingSchedule, ValidationError } from './validation';
import type { Company, CompanyAlias, CompanyDetail, CompanyInput, Compensation, CompensationInput, DashboardData, Deadline, DeadlineFilter, DeadlineItem, DeadlineInput, Document, DocumentInput, ImportBatch, ImportPlan, ImportSelections, InstrumentType, InstrumentTypeInput, MergePreview, MergeSelections, MergeableCompanyField, Position, PositionInput, UpcomingVesting, VestingSchedule, VestingScheduleInput } from '../shared/types';

/** Text fields compared for conflicts when merging two companies. board_size is numeric and handled alongside them. */
const mergeableTextFields: Exclude<MergeableCompanyField, 'name' | 'board_size'>[] = ['business_summary', 'sector', 'website', 'other_board_members', 'meeting_cadence', 'notes'];

/** "Advisory board (current)" — enough to tell two positions at the same company apart. */
const positionLabel = `(REPLACE(p.position_type,'_',' ') || ' (' || p.status || ')')`;

export class BoardTrackerDatabase {
  readonly db: Database.Database;
  constructor(path: string) { this.db = new Database(path); this.db.pragma('foreign_keys = ON'); this.db.pragma('journal_mode = WAL'); runMigrations(this.db); }
  close(): void { this.db.close(); }
  private one<T>(sql: string, ...params: unknown[]): T { return this.db.prepare(sql).get(...params) as T; }
  private ensureChange(info: Database.RunResult, label: string): void { if (!info.changes) throw new ValidationError(`${label} was not found.`); }
  private duplicate(error: unknown, label: string): never { if (String(error).includes('UNIQUE')) throw new ValidationError(`A ${label} with this name already exists.`); throw error; }

  listCompanies(search = ''): Company[] { const term = typeof search === 'string' ? search.trim().slice(0, 200) : ''; return this.db.prepare(`SELECT c.*, COUNT(p.id) AS position_count FROM companies c LEFT JOIN positions p ON p.company_id=c.id WHERE c.name LIKE ? ESCAPE '\\' GROUP BY c.id ORDER BY c.name COLLATE NOCASE`).all(`%${term.replace(/[\\%_]/g, '\\$&')}%`) as Company[]; }
  getCompany(id: number): CompanyDetail | null {
    const company = this.db.prepare('SELECT c.*, COUNT(p.id) AS position_count FROM companies c LEFT JOIN positions p ON p.company_id=c.id WHERE c.id=? GROUP BY c.id').get(positiveId(id, 'Company')) as Company | undefined;
    if (!company) return null;
    const positions = this.db.prepare("SELECT * FROM positions WHERE company_id=? ORDER BY CASE status WHEN 'current' THEN 1 WHEN 'potential' THEN 2 ELSE 3 END, start_date DESC, id DESC").all(company.id) as Position[];
    const byPosition = this.db.prepare('SELECT compensation.*, instrument_types.name AS instrument_type_name FROM compensation LEFT JOIN instrument_types ON instrument_types.id=compensation.instrument_type_id WHERE compensation.position_id=? ORDER BY compensation.id DESC');
    const activeSchedule = this.db.prepare('SELECT * FROM vesting_schedules WHERE compensation_id=? ORDER BY id DESC LIMIT 1');
    const documents = this.db.prepare('SELECT documents.*, positions.status AS position_status, positions.position_type, compensation.type AS compensation_type, compensation.quantity AS compensation_quantity, instrument_types.name AS instrument_type_name FROM documents LEFT JOIN positions ON positions.id=documents.position_id LEFT JOIN compensation ON compensation.id=documents.compensation_id LEFT JOIN instrument_types ON instrument_types.id=compensation.instrument_type_id WHERE documents.company_id=? ORDER BY documents.status DESC, documents.document_date IS NULL, documents.document_date DESC, documents.id DESC').all(company.id) as Document[];
    const aliases = this.db.prepare('SELECT * FROM company_aliases WHERE company_id=? ORDER BY created_at DESC, id DESC').all(company.id) as CompanyAlias[];
    return { ...company, aliases, positions: positions.map((position) => ({ ...position, compensation: (byPosition.all(position.id) as Compensation[]).map((compensation) => (((row) => { const active_vesting_schedule = row ? withEffectiveEnd(row) : null; return { ...compensation, active_vesting_schedule, vesting_summary: active_vesting_schedule ? calculateVestingSummary(active_vesting_schedule) : undefined }; })((activeSchedule.get(compensation.id) as VestingSchedule | undefined) ?? null))) })), documents };
  }
  createCompany(input: CompanyInput): Company { const v = validateCompany(input); try { const result = this.db.prepare('INSERT INTO companies (name,business_summary,sector,website,board_size,other_board_members,meeting_cadence,notes) VALUES (@name,@business_summary,@sector,@website,@board_size,@other_board_members,@meeting_cadence,@notes)').run(v); return this.getCompany(result.lastInsertRowid as number)!; } catch (error) { return this.duplicate(error, 'company'); } }
  updateCompany(id: number, input: CompanyInput): Company {
    const v = validateCompany(input);
    const companyId = positiveId(id, 'Company');
    const previous = this.db.prepare('SELECT name FROM companies WHERE id=?').pluck().get(companyId) as string | undefined;
    if (previous === undefined) throw new Error('Company not found.');
    const renamed = previous.toLowerCase() !== v.name.toLowerCase();
    // A rename must not steal a name another company is already remembered by, or the importer
    // would have two candidates for the same string and could attach records to the wrong company.
    if (renamed) {
      const clash = this.db.prepare('SELECT company_id FROM company_aliases WHERE name=? COLLATE NOCASE').pluck().get(v.name) as number | undefined;
      if (clash !== undefined && clash !== companyId) throw new Error(`"${v.name}" is already a former name of ${this.db.prepare('SELECT name FROM companies WHERE id=?').pluck().get(clash)}. Pick a different name, or remove that former name first.`);
    }
    try {
      return this.db.transaction(() => {
        const result = this.db.prepare('UPDATE companies SET name=@name,business_summary=@business_summary,sector=@sector,website=@website,board_size=@board_size,other_board_members=@other_board_members,meeting_cadence=@meeting_cadence,notes=@notes,updated_at=CURRENT_TIMESTAMP WHERE id=@id').run({ ...v, id: companyId });
        this.ensureChange(result, 'Company');
        // Remember what it used to be called, so an import file written against the old name still
        // matches. Any alias equal to the new name is dropped: a company is not its own former name.
        if (renamed) {
          this.db.prepare("INSERT OR IGNORE INTO company_aliases(company_id,name,source) VALUES (?,?,'rename')").run(companyId, previous);
          this.db.prepare('DELETE FROM company_aliases WHERE company_id=? AND name=? COLLATE NOCASE').run(companyId, v.name);
        }
        return this.getCompany(companyId)!;
      })();
    } catch (error) { return this.duplicate(error, 'company'); }
  }

  listCompanyAliases(companyId: number): CompanyAlias[] { return this.db.prepare('SELECT * FROM company_aliases WHERE company_id=? ORDER BY created_at DESC, id DESC').all(positiveId(companyId, 'Company')) as CompanyAlias[]; }

  addCompanyAlias(companyId: number, name: string): CompanyAlias {
    const id = positiveId(companyId, 'Company');
    const trimmed = (name ?? '').trim();
    if (!trimmed) throw new Error('A former name is required.');
    if ((this.db.prepare('SELECT name FROM companies WHERE id=?').pluck().get(id) as string | undefined)?.toLowerCase() === trimmed.toLowerCase()) throw new Error('That is the company\u2019s current name.');
    const owner = this.db.prepare('SELECT id FROM companies WHERE name=? COLLATE NOCASE').pluck().get(trimmed) as number | undefined;
    if (owner !== undefined) throw new Error(`"${trimmed}" is the current name of another company.`);
    try { const result = this.db.prepare("INSERT INTO company_aliases(company_id,name,source) VALUES (?,?,'manual')").run(id, trimmed); return this.db.prepare('SELECT * FROM company_aliases WHERE id=?').get(result.lastInsertRowid) as CompanyAlias; }
    catch (error) { if (String(error).includes('UNIQUE')) throw new Error(`"${trimmed}" is already recorded as a former name.`); throw error; }
  }

  deleteCompanyAlias(aliasId: number): void { const result = this.db.prepare('DELETE FROM company_aliases WHERE id=?').run(positiveId(aliasId, 'Former name')); this.ensureChange(result, 'Former name'); }
  deleteCompany(id: number): void { const result = this.db.prepare('DELETE FROM companies WHERE id=?').run(positiveId(id, 'Company')); this.ensureChange(result, 'Company'); }

  /**
   * What merging `otherId` into `keepId` would do: every profile field where the two disagree (so
   * the caller can ask which to keep), plus how many positions, documents, deadlines, and former
   * names would move over. Nothing is written here — {@link mergeCompanies} performs the real
   * change once the conflicts are resolved.
   */
  mergeCompanyPreview(keepId: number, otherId: number): MergePreview {
    const keep = this.db.prepare('SELECT * FROM companies WHERE id=?').get(positiveId(keepId, 'Company')) as Company | undefined;
    const other = this.db.prepare('SELECT * FROM companies WHERE id=?').get(positiveId(otherId, 'Company')) as Company | undefined;
    if (!keep) throw new ValidationError('The company to keep was not found.');
    if (!other) throw new ValidationError('The company to merge in was not found.');
    if (keep.id === other.id) throw new ValidationError('Choose two different companies to merge.');
    const conflicts: MergePreview['conflicts'] = [{ field: 'name', keep_value: keep.name, other_value: other.name }];
    for (const field of mergeableTextFields) { const keepValue = keep[field] as string | null; const otherValue = other[field] as string | null; if (keepValue && otherValue && keepValue.trim().toLowerCase() !== otherValue.trim().toLowerCase()) conflicts.push({ field, keep_value: keepValue, other_value: otherValue }); }
    if (keep.board_size != null && other.board_size != null && keep.board_size !== other.board_size) conflicts.push({ field: 'board_size', keep_value: String(keep.board_size), other_value: String(other.board_size) });
    const moved_positions = this.db.prepare('SELECT COUNT(*) FROM positions WHERE company_id=?').pluck().get(other.id) as number;
    const moved_documents = this.db.prepare('SELECT COUNT(*) FROM documents WHERE company_id=?').pluck().get(other.id) as number;
    const moved_deadlines = this.db.prepare('SELECT COUNT(*) FROM deadlines WHERE company_id=?').pluck().get(other.id) as number;
    const moved_aliases = (this.db.prepare('SELECT COUNT(*) FROM company_aliases WHERE company_id=?').pluck().get(other.id) as number) + 1; // +1 for other's own name, kept as an alias.
    return { keep, other, conflicts, moved_positions, moved_documents, moved_deadlines, moved_aliases };
  }

  /**
   * Merge `otherId` into `keepId`: positions, documents, deadlines, and former names move to the
   * kept company, `other`'s name is recorded as a former name of it (so an import or search for
   * the merged-away name still finds this company), conflicting fields take whichever side
   * `selections` says to keep, and `other` is deleted. Runs as one transaction — either everything
   * above happens or nothing does.
   */
  mergeCompanies(keepId: number, otherId: number, selections: MergeSelections = {}): CompanyDetail {
    const preview = this.mergeCompanyPreview(keepId, otherId);
    const resolve = (field: MergeableCompanyField): string | number | null => { const conflict = preview.conflicts.find((item) => item.field === field); const fromOther = (preview.other as unknown as Record<string, unknown>)[field] as string | number | null; const fromKeep = (preview.keep as unknown as Record<string, unknown>)[field] as string | number | null; if (!conflict) return fromKeep ?? fromOther ?? null; return (selections[field] ?? 'keep') === 'other' ? fromOther : fromKeep; };
    return this.db.transaction(() => {
      // Move dependent records before deleting `other`, since positions and deadlines cascade on
      // delete and documents require a company_id — none of this may survive past the DELETE below.
      this.db.prepare('UPDATE positions SET company_id=? WHERE company_id=?').run(preview.keep.id, preview.other.id);
      this.db.prepare('UPDATE documents SET company_id=? WHERE company_id=?').run(preview.keep.id, preview.other.id);
      this.db.prepare('UPDATE deadlines SET company_id=? WHERE company_id=?').run(preview.keep.id, preview.other.id);
      // Former names of `other` become former names of `keep`; a name already remembered for `keep`
      // (including `keep`'s own current name) is dropped rather than fought over. Aliased names are
      // globally unique, so a name still owned by `other` must be deleted — not just have a second
      // copy inserted for `keep` — or the insert would collide with `other`'s own still-live row.
      const otherAliases = this.db.prepare('SELECT id, name, source FROM company_aliases WHERE company_id=?').all(preview.other.id) as Array<{ id: number; name: string; source: 'rename' | 'manual' }>;
      const addAlias = this.db.prepare('INSERT OR IGNORE INTO company_aliases(company_id,name,source) VALUES (?,?,?)');
      const deleteAliasById = this.db.prepare('DELETE FROM company_aliases WHERE id=?');
      for (const alias of otherAliases) {
        deleteAliasById.run(alias.id);
        if (alias.name.toLowerCase() !== preview.keep.name.toLowerCase()) addAlias.run(preview.keep.id, alias.name, alias.source);
      }
      if (preview.other.name.toLowerCase() !== preview.keep.name.toLowerCase()) addAlias.run(preview.keep.id, preview.other.name, 'rename');
      this.db.prepare('DELETE FROM company_aliases WHERE company_id=?').run(preview.other.id);
      const resolved: Required<CompanyInput> = { name: String(resolve('name')), business_summary: resolve('business_summary') as string | null, sector: resolve('sector') as string | null, website: resolve('website') as string | null, board_size: resolve('board_size') as number | null, other_board_members: resolve('other_board_members') as string | null, meeting_cadence: resolve('meeting_cadence') as string | null, notes: resolve('notes') as string | null };
      const chosenName = resolved.name.toLowerCase();
      // If the merged-away name was chosen, it must not remain as its own alias, or a rename below
      // (which records the old name as an alias) would collide with it.
      this.db.prepare('DELETE FROM company_aliases WHERE company_id=? AND name=? COLLATE NOCASE').run(preview.keep.id, resolved.name);
      const v = validateCompany(resolved);
      // `other` still owns its row in `companies` (name is UNIQUE there) and all of its dependent
      // data has already been moved off above, so it must be deleted before `keep` can be renamed
      // to a name `other` currently holds — otherwise choosing "other"'s name for a conflict would
      // collide with `other`'s own still-live row.
      this.db.prepare('DELETE FROM companies WHERE id=?').run(preview.other.id);
      this.db.prepare('UPDATE companies SET name=@name,business_summary=@business_summary,sector=@sector,website=@website,board_size=@board_size,other_board_members=@other_board_members,meeting_cadence=@meeting_cadence,notes=@notes,updated_at=CURRENT_TIMESTAMP WHERE id=@id').run({ ...v, id: preview.keep.id });
      if (chosenName !== preview.keep.name.toLowerCase()) this.db.prepare("INSERT OR IGNORE INTO company_aliases(company_id,name,source) VALUES (?,?,'rename')").run(preview.keep.id, preview.keep.name);
      return this.getCompany(preview.keep.id)!;
    })();
  }

  createPosition(input: PositionInput): Position { const v = validatePosition(input); const result = this.db.prepare('INSERT INTO positions(company_id,status,position_type,start_date,end_date,expected_decision_date,notes) VALUES (@company_id,@status,@position_type,@start_date,@end_date,@expected_decision_date,@notes)').run(v); return this.one<Position>('SELECT * FROM positions WHERE id=?', result.lastInsertRowid); }
  updatePosition(id: number, input: PositionInput): Position { const v = validatePosition(input); const result = this.db.prepare('UPDATE positions SET company_id=@company_id,status=@status,position_type=@position_type,start_date=@start_date,end_date=@end_date,expected_decision_date=@expected_decision_date,notes=@notes,updated_at=CURRENT_TIMESTAMP WHERE id=@id').run({ ...v, id: positiveId(id, 'Position') }); this.ensureChange(result, 'Position'); return this.one<Position>('SELECT * FROM positions WHERE id=?', id); }
  deletePosition(id: number): void { const result = this.db.prepare('DELETE FROM positions WHERE id=?').run(positiveId(id, 'Position')); this.ensureChange(result, 'Position'); }

  createCompensation(input: CompensationInput): Compensation { const v = validateCompensation(input); const result = this.db.prepare('INSERT INTO compensation(position_id,type,amount,currency,frequency,instrument_type_id,quantity,grant_price,grant_date,notes) VALUES (@position_id,@type,@amount,@currency,@frequency,@instrument_type_id,@quantity,@grant_price,@grant_date,@notes)').run(v); return this.one<Compensation>('SELECT * FROM compensation WHERE id=?', result.lastInsertRowid); }
  updateCompensation(id: number, input: CompensationInput): Compensation { const v = validateCompensation(input); return this.db.transaction(() => { const result = this.db.prepare('UPDATE compensation SET position_id=@position_id,type=@type,amount=@amount,currency=@currency,frequency=@frequency,instrument_type_id=@instrument_type_id,quantity=@quantity,grant_price=@grant_price,grant_date=@grant_date,notes=@notes,updated_at=CURRENT_TIMESTAMP WHERE id=@id').run({ ...v, id: positiveId(id, 'Compensation') }); this.ensureChange(result, 'Compensation'); if (v.type === 'cash') this.db.prepare('DELETE FROM vesting_schedules WHERE compensation_id=?').run(id); return this.one<Compensation>('SELECT * FROM compensation WHERE id=?', id); })(); }
  deleteCompensation(id: number): void { const result = this.db.prepare('DELETE FROM compensation WHERE id=?').run(positiveId(id, 'Compensation')); this.ensureChange(result, 'Compensation'); }

  listInstrumentTypes(): InstrumentType[] { return this.db.prepare('SELECT * FROM instrument_types ORDER BY name COLLATE NOCASE').all() as InstrumentType[]; }
  createInstrumentType(input: InstrumentTypeInput): InstrumentType { const v = validateInstrumentType(input); try { const result = this.db.prepare('INSERT INTO instrument_types(name,description) VALUES (@name,@description)').run(v); return this.one<InstrumentType>('SELECT * FROM instrument_types WHERE id=?', result.lastInsertRowid); } catch (error) { return this.duplicate(error, 'instrument type'); } }
  updateInstrumentType(id: number, input: InstrumentTypeInput): InstrumentType { const v = validateInstrumentType(input); try { const result = this.db.prepare('UPDATE instrument_types SET name=@name,description=@description WHERE id=@id').run({ ...v, id: positiveId(id, 'Instrument type') }); this.ensureChange(result, 'Instrument type'); return this.one<InstrumentType>('SELECT * FROM instrument_types WHERE id=?', id); } catch (error) { return this.duplicate(error, 'instrument type'); } }
  deleteInstrumentType(id: number): void { const instrumentTypeId = positiveId(id, 'Instrument type'); const inUse = this.db.prepare('SELECT COUNT(*) FROM compensation WHERE instrument_type_id=?').pluck().get(instrumentTypeId) as number; if (inUse) throw new ValidationError('This instrument type is in use by non-cash compensation and cannot be deleted.'); const result = this.db.prepare('DELETE FROM instrument_types WHERE id=?').run(instrumentTypeId); this.ensureChange(result, 'Instrument type'); }

  createVestingSchedule(input: VestingScheduleInput): VestingSchedule { const v = validateVestingSchedule(input); const result = this.db.prepare('INSERT INTO vesting_schedules(compensation_id,schedule_type,cliff_date,vesting_start,vesting_end,duration_months,cadence,notes) VALUES (@compensation_id,@schedule_type,@cliff_date,@vesting_start,@vesting_end,@duration_months,@cadence,@notes)').run(v); return this.one<VestingSchedule>('SELECT * FROM vesting_schedules WHERE id=?', result.lastInsertRowid); }
  updateVestingSchedule(id: number, input: VestingScheduleInput): VestingSchedule { const v = validateVestingSchedule(input); const result = this.db.prepare('UPDATE vesting_schedules SET compensation_id=@compensation_id,schedule_type=@schedule_type,cliff_date=@cliff_date,vesting_start=@vesting_start,vesting_end=@vesting_end,duration_months=@duration_months,cadence=@cadence,notes=@notes,updated_at=CURRENT_TIMESTAMP WHERE id=@id').run({ ...v, id: positiveId(id, 'Vesting schedule') }); this.ensureChange(result, 'Vesting schedule'); return this.one<VestingSchedule>('SELECT * FROM vesting_schedules WHERE id=?', id); }
  deleteVestingSchedule(id: number): void { const result = this.db.prepare('DELETE FROM vesting_schedules WHERE id=?').run(positiveId(id, 'Vesting schedule')); this.ensureChange(result, 'Vesting schedule'); }

  createDocument(input: DocumentInput): Document { const v = validateDocument(input); const result = this.db.prepare('INSERT INTO documents(company_id,position_id,compensation_id,document_type,file_path,file_name,description,document_date,status) VALUES (@company_id,@position_id,@compensation_id,@document_type,@file_path,@file_name,@description,@document_date,@status)').run(v); return this.one<Document>('SELECT * FROM documents WHERE id=?', result.lastInsertRowid); }
  updateDocument(id: number, input: DocumentInput): Document { const v = validateDocument(input); const result = this.db.prepare('UPDATE documents SET company_id=@company_id,position_id=@position_id,compensation_id=@compensation_id,document_type=@document_type,file_path=@file_path,file_name=@file_name,description=@description,document_date=@document_date,status=@status,updated_at=CURRENT_TIMESTAMP WHERE id=@id').run({ ...v, id: positiveId(id, 'Document') }); this.ensureChange(result, 'Document'); return this.one<Document>('SELECT * FROM documents WHERE id=?', id); }
  deleteDocument(id: number): void { const result = this.db.prepare('DELETE FROM documents WHERE id=?').run(positiveId(id, 'Document')); this.ensureChange(result, 'Document'); }

  getMeta(key: string): string | null { const row = this.db.prepare('SELECT value FROM app_meta WHERE key=?').get(key) as { value: string } | undefined; return row?.value ?? null; }
  setMeta(key: string, value: string): void { this.db.prepare("INSERT INTO app_meta(key,value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP").run(key, value); }
  /** True once the bundled sample companies have been imported, so it never happens a second time. */
  hasImportedSeed(): boolean { return this.getMeta('seed_imported_at') !== null; }

  private getDeadline(id: number): Deadline { return this.one<Deadline>('SELECT * FROM deadlines WHERE id=?', id); }
  createDeadline(input: DeadlineInput): Deadline { const v = validateDeadline(input); const result = this.db.prepare('INSERT INTO deadlines (company_id,position_id,title,deadline_type,due_date,notes) VALUES (@company_id,@position_id,@title,@deadline_type,@due_date,@notes)').run(v); return this.getDeadline(result.lastInsertRowid as number); }
  updateDeadline(id: number, input: DeadlineInput): Deadline { const v = validateDeadline(input); const result = this.db.prepare('UPDATE deadlines SET company_id=@company_id, position_id=@position_id, title=@title, deadline_type=@deadline_type, due_date=@due_date, notes=@notes, updated_at=CURRENT_TIMESTAMP WHERE id=@id').run({ ...v, id: positiveId(id, 'Deadline') }); this.ensureChange(result, 'Deadline'); return this.getDeadline(id); }
  deleteDeadline(id: number): void { const result = this.db.prepare('DELETE FROM deadlines WHERE id=?').run(positiveId(id, 'Deadline')); this.ensureChange(result, 'Deadline'); }
  setDeadlineCompleted(id: number, completed: boolean): Deadline { const result = this.db.prepare('UPDATE deadlines SET completed_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(completed ? new Date().toISOString() : null, positiveId(id, 'Deadline')); this.ensureChange(result, 'Deadline'); return this.getDeadline(id); }

  /**
   * Everything with a date attached to it, in one list: the deadlines you entered, plus the ones
   * already implied by a position or a vesting schedule. Derived rows carry no id and are read-only
   * here — you change them by editing the position or the schedule they come from.
   */
  listDeadlines(filter: DeadlineFilter = {}, asOf = today()): DeadlineItem[] {
    const company = filter.company_id == null ? null : positiveId(filter.company_id, 'Company');
    const scope = company == null ? '' : ' AND p.company_id=@company';
    const rows: DeadlineRow[] = [
      ...this.db.prepare(`SELECT 'tracked' AS source, d.id, d.title, NULL AS detail, d.due_date, d.company_id, c.name AS company_name, d.position_id, d.deadline_type, d.notes, d.completed_at FROM deadlines d LEFT JOIN companies c ON c.id=d.company_id WHERE 1=1${company == null ? '' : ' AND d.company_id=@company'}`).all({ company }) as DeadlineRow[],
      ...this.db.prepare(`SELECT 'decision' AS source, NULL AS id, 'Decision expected' AS title, ${positionLabel} AS detail, p.expected_decision_date AS due_date, p.company_id, c.name AS company_name, p.id AS position_id, 'decision' AS deadline_type, p.notes, NULL AS completed_at FROM positions p JOIN companies c ON c.id=p.company_id WHERE p.status='potential' AND p.expected_decision_date IS NOT NULL${scope}`).all({ company }) as DeadlineRow[],
      ...this.db.prepare(`SELECT 'term_end' AS source, NULL AS id, 'Term ends' AS title, ${positionLabel} AS detail, p.end_date AS due_date, p.company_id, c.name AS company_name, p.id AS position_id, 'review' AS deadline_type, p.notes, NULL AS completed_at FROM positions p JOIN companies c ON c.id=p.company_id WHERE p.status='current' AND p.end_date IS NOT NULL${scope}`).all({ company }) as DeadlineRow[],
      ...this.vestingDeadlineRows(company),
    ];
    return buildDeadlineItems(rows, asOf, filter.include_completed === true);
  }

  /** Cliff and end dates from the newest schedule on each award. */
  private vestingDeadlineRows(company: number | null): DeadlineRow[] {
    const rows = this.db.prepare(`SELECT vs.*, p.company_id, p.id AS position_id, c.name AS company_name, comp.quantity, it.name AS instrument_type_name FROM vesting_schedules vs JOIN compensation comp ON comp.id=vs.compensation_id JOIN positions p ON p.id=comp.position_id JOIN companies c ON c.id=p.company_id LEFT JOIN instrument_types it ON it.id=comp.instrument_type_id WHERE vs.id=(SELECT newer.id FROM vesting_schedules newer WHERE newer.compensation_id=vs.compensation_id ORDER BY newer.id DESC LIMIT 1)${company == null ? '' : ' AND p.company_id=@company'}`).all({ company }) as Array<VestingSchedule & { company_id: number; position_id: number; company_name: string; quantity: number | null; instrument_type_name: string | null }>;
    const out: DeadlineRow[] = [];
    for (const row of rows) {
      const award = [row.quantity == null ? null : row.quantity.toLocaleString(), row.instrument_type_name].filter(Boolean).join(' ') || 'Award';
      const base = { id: null, company_id: row.company_id, company_name: row.company_name, position_id: row.position_id, notes: row.notes, completed_at: null };
      if (row.cliff_date) out.push({ ...base, source: 'vesting_cliff', title: 'Vesting cliff', detail: award, due_date: row.cliff_date, deadline_type: 'review' });
      const end = withEffectiveEnd(row).effective_vesting_end;
      if (end) out.push({ ...base, source: 'vesting_end', title: 'Fully vested', detail: award, due_date: end, deadline_type: 'review' });
    }
    return out;
  }

  dashboard(today = new Date().toISOString().slice(0, 10)): DashboardData {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS count FROM positions GROUP BY status').all() as {status: 'current'|'former'|'potential'; count: number}[];
    const counts = { current: 0, former: 0, potential: 0 }; rows.forEach((row) => counts[row.status] = row.count);
    const vestingRows = this.db.prepare(`SELECT vesting_schedules.*, compensation.position_id, positions.company_id, companies.name AS company_name, compensation.quantity, instrument_types.name AS instrument_type_name FROM vesting_schedules JOIN compensation ON compensation.id=vesting_schedules.compensation_id JOIN positions ON positions.id=compensation.position_id JOIN companies ON companies.id=positions.company_id LEFT JOIN instrument_types ON instrument_types.id=compensation.instrument_type_id WHERE vesting_schedules.id=(SELECT newer.id FROM vesting_schedules newer WHERE newer.compensation_id=vesting_schedules.compensation_id ORDER BY newer.id DESC LIMIT 1) ORDER BY COALESCE(vesting_schedules.vesting_end, date(vesting_schedules.vesting_start, '+' || vesting_schedules.duration_months || ' months')) IS NULL, COALESCE(vesting_schedules.vesting_end, date(vesting_schedules.vesting_start, '+' || vesting_schedules.duration_months || ' months')) ASC, companies.name COLLATE NOCASE`).all() as Array<Omit<UpcomingVesting, 'vesting_summary'>>;
    const upcoming_vesting = vestingRows.map((row) => { const schedule = withEffectiveEnd(row); return { ...schedule, vesting_summary: calculateVestingSummary(schedule, today) }; }).filter((schedule) => schedule.vesting_summary.kind === 'percentage' && (schedule.vesting_summary.percentage ?? 0) > 0 && (schedule.vesting_summary.percentage ?? 100) < 100) as UpcomingVesting[];
    const missing_documents = this.db.prepare('SELECT documents.*, companies.name AS company_name, positions.status AS position_status, positions.position_type, compensation.type AS compensation_type, compensation.quantity AS compensation_quantity, instrument_types.name AS instrument_type_name FROM documents JOIN companies ON companies.id=documents.company_id LEFT JOIN positions ON positions.id=documents.position_id LEFT JOIN compensation ON compensation.id=documents.compensation_id LEFT JOIN instrument_types ON instrument_types.id=compensation.instrument_type_id WHERE documents.status=\'missing\' ORDER BY companies.name COLLATE NOCASE, documents.document_type COLLATE NOCASE, documents.id').all() as DashboardData['missing_documents'];
    return { counts, upcoming: this.db.prepare("SELECT p.*, c.name AS company_name FROM positions p JOIN companies c ON c.id=p.company_id WHERE p.status='potential' ORDER BY p.expected_decision_date IS NULL, p.expected_decision_date ASC, c.name COLLATE NOCASE").all() as DashboardData['upcoming'], upcoming_vesting, missing_documents, deadlines: this.listDeadlines({}, today).slice(0, 8) };
  }
  previewExtractedImport(contents: string, sourceLabel: string, selections: ImportSelections = {}): ImportPlan { return previewImport(this.db, parseImportFile(contents, sourceLabel), selections); }
  commitExtractedImport(contents: string, sourceLabel: string, selections: ImportSelections = {}): ImportPlan { return commitImport(this.db, parseImportFile(contents, sourceLabel), selections); }
  listImportBatches(): ImportBatch[] { return this.db.prepare('SELECT id,source_label,source_tool,source_reference,source_notes,schema_version,generated_at,summary_json,imported_at FROM import_batches ORDER BY imported_at DESC, id DESC LIMIT 100').all() as ImportBatch[]; }

  importSeedCompanies(seed: unknown): { inserted: number; skipped: number } { if (!Array.isArray(seed)) throw new ValidationError('Seed data must be an array.'); const insert = this.db.prepare('INSERT OR IGNORE INTO companies(name,business_summary,sector,website) VALUES (@name,@business_summary,@sector,@website)'); let inserted = 0; let skipped = 0; this.db.transaction(() => seed.forEach((item) => { const i = item as Record<string, unknown>; const data = validateCompany({ name: i.name as string, business_summary: i.business_summary as string | null, sector: i.sector as string | null, website: i.website as string | null }); const result = insert.run(data); if (result.changes) inserted++; else skipped++; }))(); return { inserted, skipped }; }
}
