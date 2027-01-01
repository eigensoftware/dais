import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let vite;
let fmt;

before(async () => {
  vite = await createServer({ root: webRoot, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  fmt = await vite.ssrLoadModule('/src/model/format.ts');
});

after(async () => { await vite?.close(); });

describe('words and sentence acronym formatting', () => {
  it('formats UX, iOS, OS, and existing acronyms accurately', () => {
    assert.equal(fmt.words('ux_review'), 'UX review');
    assert.equal(fmt.words('ios_release'), 'iOS release');
    assert.equal(fmt.words('os_kernel'), 'OS kernel');
    assert.equal(fmt.words('qa_ci_pr_sla_slo_gm'), 'QA CI PR SLA SLO GM');
    assert.equal(fmt.words('macos_build'), 'macOS build');
    assert.equal(fmt.words('ipados_sync'), 'iPadOS sync');
  });

  it('does not corrupt leading mixed-case tokens in sentence()', () => {
    assert.equal(fmt.sentence('ios'), 'iOS');
    assert.equal(fmt.sentence('ios_release'), 'iOS release');
    assert.equal(fmt.sentence('macos_app'), 'macOS app');
    assert.equal(fmt.sentence('ux_review'), 'UX review');
    assert.equal(fmt.sentence('os_upgrade'), 'OS upgrade');
    assert.equal(fmt.sentence('proposal_review'), 'Proposal review');
    assert.equal(fmt.sentence(''), '');
    assert.equal(fmt.sentence(null), '');
  });

  it('does not alter substrings inside ordinary words', () => {
    assert.equal(fmt.sentence('proposal_review'), 'Proposal review');
    assert.equal(fmt.sentence('postmortem'), 'Postmortem');
    assert.equal(fmt.sentence('closed_out'), 'Closed out');
    assert.equal(fmt.sentence('curious_flux'), 'Curious flux');
  });
});

describe('wingLabel 3D nameplate & board formatting', () => {
  it('preserves CamelCase company capitalization on matching slugs', () => {
    assert.equal(fmt.wingLabel('acmecorp', 'AcmeCorp'), 'AcmeCorp');
    assert.equal(fmt.wingLabel('acmecorp-ios', 'AcmeCorp'), 'AcmeCorp iOS');
    assert.equal(fmt.wingLabel('acmecorp-ux', 'AcmeCorp'), 'AcmeCorp UX');
    assert.equal(fmt.wingLabel('acmecorp-os', 'AcmeCorp'), 'AcmeCorp OS');
    assert.equal(fmt.wingLabel('acmecorp-gm', 'AcmeCorp'), 'AcmeCorp GM');
    assert.equal(fmt.wingLabel('acmecorp-site', 'AcmeCorp'), 'AcmeCorp site');
    assert.equal(fmt.wingLabel('acmecorp-ios-ux', 'AcmeCorp'), 'AcmeCorp iOS UX');
  });

  it('matches hyphenated slugs against CamelCase and multi-word company names', () => {
    assert.equal(fmt.wingLabel('acme-corp-ios', 'AcmeCorp'), 'AcmeCorp iOS');
    assert.equal(fmt.wingLabel('acme-corp-ux', 'AcmeCorp'), 'AcmeCorp UX');
    assert.equal(fmt.wingLabel('acmecorp-ios', 'AcmeCorp Labs'), 'AcmeCorp iOS');
    assert.equal(fmt.wingLabel('acmecorp-labs-ux', 'AcmeCorp Labs'), 'AcmeCorp Labs UX');
    assert.equal(fmt.wingLabel('pulsewave-os', 'Studio PulseWave'), 'PulseWave OS');
    assert.equal(fmt.wingLabel('ux-acmecorp', 'AcmeCorp'), 'UX AcmeCorp');
  });

  it('handles lowerCamelCase and all-caps brand names cleanly', () => {
    assert.equal(fmt.wingLabel('icloud-ios', 'iCloud'), 'iCloud iOS');
    assert.equal(fmt.wingLabel('myos-ux', 'MyOS'), 'MyOS UX');
    assert.equal(fmt.wingLabel('acme-os', 'ACME'), 'ACME OS');
    assert.equal(fmt.wingLabel('bio-tech-ios', 'Bio-Tech'), 'Bio-Tech iOS');
    assert.equal(fmt.wingLabel('biotech-ux', 'Bio-Tech'), 'Bio-Tech UX');
  });

  it('falls back to sentence case when company is absent or all-lowercase', () => {
    assert.equal(fmt.wingLabel('dais-os', 'dais'), 'Dais OS');
    assert.equal(fmt.wingLabel('dais-site', 'dais'), 'Dais site');
    assert.equal(fmt.wingLabel('ios-app'), 'iOS app');
    assert.equal(fmt.wingLabel('ux-research'), 'UX research');
    assert.equal(fmt.wingLabel('os-core'), 'OS core');
    assert.equal(fmt.wingLabel('acmecorp_ios', 'AcmeCorp'), 'AcmeCorp iOS');
    assert.equal(fmt.wingLabel(''), '');
  });

  it('preserves existing demo wing label output', () => {
    assert.equal(fmt.wingLabel('sundial-app', 'Sundial Studio'), 'Sundial app');
    assert.equal(fmt.wingLabel('sundial-growth', 'Sundial Studio'), 'Sundial growth');
    assert.equal(fmt.wingLabel('meridian-core', 'Meridian Capital'), 'Meridian core');
    assert.equal(fmt.wingLabel('meridian-ops', 'Meridian Capital'), 'Meridian ops');
    assert.equal(fmt.wingLabel('meridian-gm', 'Meridian Capital'), 'Meridian GM');
    assert.equal(fmt.wingLabel('harbor-advisory', 'Harbor Counsel'), 'Harbor advisory');
    assert.equal(fmt.wingLabel('dais', 'Dais'), 'Dais');
    assert.equal(fmt.wingLabel('dais-site', 'Dais'), 'Dais site');
  });
});
