export function createStaffQueries({ rpc, queryClient, requireContext, resourceKey, getGeneration, invalidate }) {
  function assertCurrent(generation) {
    if (getGeneration() !== generation) throw Error('A sessão mudou durante a operação.');
  }

  async function read(name, key, params = {}) {
    const generation = getGeneration();
    const company = requireContext().companyId;
    const result = await queryClient.fetchQuery({
      queryKey: [...resourceKey('staff'), ...key],
      queryFn: ({ signal }) => rpc(name, { p_company_id: company, ...params }, { signal }),
    });
    assertCurrent(generation);
    return structuredClone(result);
  }

  async function write(name, params) {
    const generation = getGeneration();
    const queryKey = resourceKey('staff');
    const result = await rpc(name, { p_company_id: requireContext().companyId, ...params });
    assertCurrent(generation);
    await queryClient.cancelQueries({ queryKey });
    assertCurrent(generation);
    await invalidate('staff');
    assertCurrent(generation);
    return structuredClone(result);
  }

  return {
    listStaff: () => read('sp_staff_list', ['directory']),
    saveStaffRecord: (resource, record, expectedVersion) => write('sp_staff_save', {
      p_resource: resource, p_record: record, p_expected_version: expectedVersion ?? null,
    }),
    getStaffWeek: (week) => read('sp_staff_week', ['week', week], { p_week: week }),
    saveStaffWeek: (week, entries, expectedVersion, { modelId, modelVersion, draftVersion } = {}) => write('sp_staff_week_save', {
      p_week: week, p_entries: entries, p_expected_version: expectedVersion ?? null,
      p_expected_model_id: modelId ?? null, p_expected_model_version: modelVersion ?? null,
      p_expected_draft_version: draftVersion ?? null,
    }),
    listStaffAbsences: (from, to) => read('sp_staff_absences', ['absences', from ?? null, to ?? null], {
      p_from: from ?? null, p_to: to ?? null,
    }),
    saveStaffAbsence: (record, version) => write('sp_staff_absence_save', {
      p_record: record, p_expected_version: version ?? null,
    }),
  };
}
