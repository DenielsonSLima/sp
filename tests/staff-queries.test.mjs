import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient } from '@tanstack/query-core';
import { createStaffQueries } from '../shared/data/queries/staff.js';

test('a confirmed staff write cancels pending reads before reloading the company directory', async () => {
  const queryClient = new QueryClient();
  const queryKey = ['sp', 'company', 'staff'];
  let resolveOld;
  let writes = 0;
  const oldResponse = new Promise(resolve => { resolveOld = resolve; });
  const scope = createStaffQueries({
    rpc: (name, params) => {
      assert.equal(params.p_company_id, 'company');
      if (name === 'sp_staff_list') return writes ? { employees: [{ _version: 2 }] } : oldResponse;
      assert.equal(name, 'sp_staff_save');
      assert.equal(params.p_expected_version, 1);
      writes++;
      return { _version: 2 };
    },
    queryClient,
    requireContext: () => ({ companyId: 'company' }),
    resourceKey: () => queryKey,
    getGeneration: () => 0,
    invalidate: () => queryClient.invalidateQueries({ queryKey }),
  });
  const oldRead = assert.rejects(scope.listStaff(), { name: 'Error', message: 'CancelledError' });
  await scope.saveStaffRecord('employee', { id: 'worker' }, 1);
  assert.equal((await scope.listStaff()).employees[0]._version, 2);
  resolveOld({ employees: [{ _version: 1 }] });
  await oldRead;
  assert.equal(queryClient.getQueryData([...queryKey, 'directory']).employees[0]._version, 2);
});
