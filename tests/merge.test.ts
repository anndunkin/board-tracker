import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { companyInput, documentInput, positionInput, testDatabase } from './helpers';
import type { BoardTrackerDatabase } from '../src/main/database';

let db: BoardTrackerDatabase; let cleanup: () => void;
beforeEach(() => ({ db, cleanup } = testDatabase())); afterEach(() => cleanup());

describe('merge: previewing what a merge would do', () => {
  it('always flags the name as a conflict, even before any other field differs', () => {
    const keep = db.createCompany(companyInput('AutoBridge Systems'));
    const other = db.createCompany({ ...companyInput('AutoBridge, Inc.'), business_summary: keep.business_summary, sector: keep.sector, website: keep.website, board_size: keep.board_size, other_board_members: keep.other_board_members, meeting_cadence: keep.meeting_cadence, notes: keep.notes });
    const preview = db.mergeCompanyPreview(keep.id, other.id);
    expect(preview.conflicts.map((entry) => entry.field)).toEqual(['name']);
    expect(preview.conflicts[0]).toEqual({ field: 'name', keep_value: 'AutoBridge Systems', other_value: 'AutoBridge, Inc.' });
  });

  it('flags every text and numeric field that disagrees on both sides', () => {
    const keep = db.createCompany({ name: 'SuperAlign', business_summary: 'AI safety research lab.', sector: 'AI safety', website: 'superalign.test', board_size: 5, other_board_members: 'Ada Lovelace', meeting_cadence: 'Quarterly', notes: 'Initial notes' });
    const other = db.createCompany({ name: 'SuperAlign Labs', business_summary: 'Alignment and interpretability research.', sector: 'Alignment research', website: 'superalign-labs.test', board_size: 7, other_board_members: 'Grace Hopper', meeting_cadence: 'Monthly', notes: 'Different notes' });
    const preview = db.mergeCompanyPreview(keep.id, other.id);
    const fields = preview.conflicts.map((entry) => entry.field).sort();
    expect(fields).toEqual(['board_size', 'business_summary', 'meeting_cadence', 'name', 'notes', 'other_board_members', 'sector', 'website'].sort());
  });

  it('does not flag a field that is blank on one side', () => {
    const keep = db.createCompany({ ...companyInput('RiskOpsAI'), notes: null });
    const other = db.createCompany({ ...companyInput('RiskOpsAI Inc.'), notes: 'Founded by former Palantir engineers', business_summary: keep.business_summary, sector: keep.sector, website: keep.website, board_size: keep.board_size, other_board_members: keep.other_board_members, meeting_cadence: keep.meeting_cadence });
    const preview = db.mergeCompanyPreview(keep.id, other.id);
    expect(preview.conflicts.map((entry) => entry.field)).toEqual(['name']);
  });

  it('counts positions, documents, and deadlines that would move', () => {
    const keep = db.createCompany(companyInput('ArmorX.ai'));
    const other = db.createCompany(companyInput('ArmorX Security'));
    db.createPosition(positionInput(other.id));
    db.createPosition(positionInput(other.id));
    db.createDocument(documentInput(other.id));
    db.createDeadline({ company_id: other.id, deadline_type: 'board_meeting', title: 'Q3 board meeting', due_date: '2026-09-01' });
    const preview = db.mergeCompanyPreview(keep.id, other.id);
    expect(preview.moved_positions).toBe(2);
    expect(preview.moved_documents).toBe(1);
    expect(preview.moved_deadlines).toBe(1);
    expect(preview.moved_aliases).toBe(1); // just other's own name; it has no former names of its own yet.
  });

  it('rejects merging a company into itself', () => {
    const company = db.createCompany(companyInput('Open Origin'));
    expect(() => db.mergeCompanyPreview(company.id, company.id)).toThrow(/two different companies/);
  });

  it('rejects unknown company ids', () => {
    const company = db.createCompany(companyInput('Open Policy'));
    expect(() => db.mergeCompanyPreview(company.id, 999999)).toThrow(/not found/);
    expect(() => db.mergeCompanyPreview(999999, company.id)).toThrow(/not found/);
  });
});

describe('merge: performing the merge', () => {
  it('fills in non-conflicting fields automatically without needing a selection', () => {
    const keep = db.createCompany({ ...companyInput('Bowtie Security'), website: null });
    const other = db.createCompany({ ...companyInput('Bowtie Sec Inc.'), website: 'bowtie.test', business_summary: keep.business_summary, sector: keep.sector, board_size: keep.board_size, other_board_members: keep.other_board_members, meeting_cadence: keep.meeting_cadence, notes: keep.notes });
    const merged = db.mergeCompanies(keep.id, other.id, { name: 'keep' });
    expect(merged.website).toBe('bowtie.test');
    expect(merged.name).toBe('Bowtie Security');
  });

  it('defaults every unresolved conflicting field to the kept company\u2019s value', () => {
    const keep = db.createCompany({ ...companyInput('CrowdGenAI'), sector: 'Crowdsourced data' });
    const other = db.createCompany({ ...companyInput('CrowdGen AI Inc.'), sector: 'Synthetic data' });
    const merged = db.mergeCompanies(keep.id, other.id);
    expect(merged.name).toBe('CrowdGenAI');
    expect(merged.sector).toBe('Crowdsourced data');
  });

  it('applies an explicit choice to take the other company\u2019s value for a field', () => {
    const keep = db.createCompany({ ...companyInput('Global Interconnection Group'), sector: 'Utilities' });
    const other = db.createCompany({ ...companyInput('GIG Holdings'), sector: 'Grid infrastructure' });
    const merged = db.mergeCompanies(keep.id, other.id, { name: 'keep', sector: 'other' });
    expect(merged.sector).toBe('Grid infrastructure');
    expect(merged.name).toBe('Global Interconnection Group');
  });

  it('reassigns positions, documents, and deadlines from the merged-away company', () => {
    const keep = db.createCompany(companyInput('WayMaker Partners'));
    const other = db.createCompany(companyInput('WayMaker Advisors'));
    const position = db.createPosition(positionInput(other.id));
    const document = db.createDocument(documentInput(other.id));
    const deadline = db.createDeadline({ company_id: other.id, deadline_type: 'filing', title: 'Annual filing', due_date: '2026-12-01' });

    db.mergeCompanies(keep.id, other.id, { name: 'keep' });

    const detail = db.getCompany(keep.id)!;
    expect(detail.positions.map((entry) => entry.id)).toContain(position.id);
    expect(detail.documents.map((entry) => entry.id)).toContain(document.id);
    expect(db.listDeadlines({}).find((entry) => entry.id === deadline.id)?.company_id).toBe(keep.id);
    expect(db.getCompany(other.id)).toBeNull();
  });

  it('records the merged-away name as a former name of the kept company', () => {
    const keep = db.createCompany(companyInput('KELA Cyber'));
    const other = db.createCompany(companyInput('KELA Group'));
    db.mergeCompanies(keep.id, other.id, { name: 'keep' });
    expect(db.getCompany(keep.id)?.aliases.map((alias) => alias.name)).toContain('KELA Group');
  });

  it('carries over the merged-away company\u2019s own former names', () => {
    const keep = db.createCompany(companyInput('Open Origin'));
    const other = db.createCompany(companyInput('Origin Materials'));
    db.addCompanyAlias(other.id, 'Origin Mat. Inc.');
    db.mergeCompanies(keep.id, other.id, { name: 'keep' });
    const aliasNames = db.getCompany(keep.id)?.aliases.map((alias) => alias.name) ?? [];
    expect(aliasNames).toContain('Origin Materials');
    expect(aliasNames).toContain('Origin Mat. Inc.');
  });

  it('does not duplicate a former name that matches the kept company\u2019s current name', () => {
    const keep = db.createCompany(companyInput('AutoBridge Systems'));
    const other = db.createCompany(companyInput('AutoBridge Systems Inc.'));
    // `other` once went by exactly `keep`'s current name, before `keep` existed under that name.
    // The app's own alias/rename paths would refuse to create this today, but old data can carry
    // it, and the merge must not choke on — or duplicate — a former name it already holds.
    db.db.prepare("INSERT INTO company_aliases(company_id,name,source) VALUES (?,?,'rename')").run(other.id, 'AutoBridge Systems');
    const merged = db.mergeCompanies(keep.id, other.id, { name: 'keep' });
    expect(merged.aliases.filter((alias) => alias.name === 'AutoBridge Systems')).toHaveLength(0);
  });

  it('when the other company\u2019s name is chosen, the kept company\u2019s original name becomes the alias instead', () => {
    const keep = db.createCompany(companyInput('SuperAlign'));
    const other = db.createCompany(companyInput('SuperAlign Labs'));
    const merged = db.mergeCompanies(keep.id, other.id, { name: 'other' });
    expect(merged.name).toBe('SuperAlign Labs');
    expect(merged.aliases.map((alias) => alias.name)).toContain('SuperAlign');
    expect(merged.aliases.map((alias) => alias.name)).not.toContain('SuperAlign Labs');
  });

  it('throws when asked to merge a company into itself', () => {
    const company = db.createCompany(companyInput('RiskOpsAI'));
    expect(() => db.mergeCompanies(company.id, company.id)).toThrow(/two different companies/);
  });

  it('rolls back entirely if the resolved company data fails validation', () => {
    const keep = db.createCompany({ ...companyInput('Bowtie Security'), board_size: 5 });
    const other = db.createCompany({ ...companyInput('Bowtie Sec'), board_size: 6 });
    const position = db.createPosition(positionInput(other.id));
    // Simulate legacy data written before board_size validation existed, so `other` carries a
    // value that could never be entered through the app today but must still be handled safely.
    db.db.prepare('UPDATE companies SET board_size=-3 WHERE id=?').run(other.id);

    // Choosing that out-of-range board_size makes the merge's final validateCompany call fail.
    // Nothing — not the position reassignment, not the alias bookkeeping, not the deletion of
    // `other` — should have taken effect once that throws.
    expect(() => db.mergeCompanies(keep.id, other.id, { name: 'keep', board_size: 'other' })).toThrow(/Board size/);
    expect(db.getCompany(keep.id)?.board_size).toBe(5);
    expect(db.getCompany(keep.id)?.positions).toEqual([]);
    expect(db.getCompany(other.id)).not.toBeNull();
    expect(db.getCompany(other.id)?.positions.map((entry) => entry.id)).toEqual([position.id]);
  });
});
