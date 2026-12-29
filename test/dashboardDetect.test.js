import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DASHBOARD_URL, isDashboardTab, publicFormUrl } from '../chrome-extension/src/forms.js';

describe('dashboardDetect', () => {
  it('recognizes the dashboard by title even on the clients hash', () => {
    assert.equal(isDashboardTab({
      title: 'Operacional PCBR',
      url: 'http://localhost:5173/#clients',
    }), true);
  });

  it('recognizes production hosts without a hash', () => {
    assert.equal(isDashboardTab({
      title: 'Panel',
      url: 'https://herramientas-devpcbr-dashboard-operacional-pcbr.ess6g1.easypanel.host/',
    }), true);
  });

  it('does not treat Kommo as the dashboard', () => {
    assert.equal(isDashboardTab({
      title: 'Kommo',
      url: 'https://cubanosbr.kommo.com/leads/detail/35253232',
    }), false);
  });

  it('builds the public form query used by the dashboard', () => {
    assert.equal(
      publicFormUrl(DEFAULT_DASHBOARD_URL, 'abc123'),
      'https://herramientas-devpcbr-dashboard-operacional-pcbr.ess6g1.easypanel.host/?formulario=abc123',
    );
  });
});
