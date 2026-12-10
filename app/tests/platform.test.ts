import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setupDomGlobals } from './testEnv.ts';
import {
  getAppPlatform,
  getDistChannel,
  isStoreDistribution,
  platformFeatures,
} from '../src/lib/platform.ts';

describe('platform.ts feature-flag & distribution channel behavior', () => {
  it('excludes self-update UI and APK updater on Google Play Android builds', () => {
    setupDomGlobals({
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8)',
      tauri: true,
      distChannel: 'play',
    });

    assert.equal(getAppPlatform(), 'android');
    assert.equal(getDistChannel(), 'play');
    assert.equal(isStoreDistribution(), true);
    assert.equal(platformFeatures.supportsSelfUpdateUI(), false);
    assert.equal(platformFeatures.supportsApkSelfUpdater(), false);
    assert.equal(platformFeatures.supportsHardwareBackButton(), true);
    assert.equal(platformFeatures.supportsAndroidSystemBars(), true);
  });

  it('enables APK self-updater and self-update UI on GitHub Android builds', () => {
    setupDomGlobals({
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8)',
      tauri: true,
      distChannel: 'github',
    });

    assert.equal(getAppPlatform(), 'android');
    assert.equal(isStoreDistribution(), false);
    assert.equal(platformFeatures.supportsSelfUpdateUI(), true);
    assert.equal(platformFeatures.supportsApkSelfUpdater(), true);
  });

  it('excludes self-update UI and Android hooks on iOS builds', () => {
    setupDomGlobals({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      tauri: true,
      distChannel: 'appstore',
    });

    assert.equal(getAppPlatform(), 'ios');
    assert.equal(getDistChannel(), 'appstore');
    assert.equal(isStoreDistribution(), true);
    assert.equal(platformFeatures.supportsSelfUpdateUI(), false);
    assert.equal(platformFeatures.supportsApkSelfUpdater(), false);
    assert.equal(platformFeatures.supportsHardwareBackButton(), false);
    assert.equal(platformFeatures.supportsAndroidSystemBars(), false);
  });

  it('enables non-store self-update checks on Linux desktop builds', () => {
    setupDomGlobals({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      tauri: true,
      distChannel: 'linux',
    });

    assert.equal(getAppPlatform(), 'linux');
    assert.equal(getDistChannel(), 'linux');
    assert.equal(isStoreDistribution(), false);
    assert.equal(platformFeatures.supportsSelfUpdateUI(), true);
    assert.equal(platformFeatures.supportsApkSelfUpdater(), false);
    assert.equal(platformFeatures.supportsHardwareBackButton(), false);
  });
});
