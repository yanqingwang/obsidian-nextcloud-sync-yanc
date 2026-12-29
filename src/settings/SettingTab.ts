import { App, Platform, PluginSettingTab, Setting, SettingGroup, Notice, SecretComponent, TextComponent, SliderComponent } from 'obsidian';
import type { SettingControl, SettingDefinitionGroup, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import type ObsidianNextcloudsync from '../main';
import { LoginFlowError, DavSyncSettings, NetworkError } from '../types';
import { parseMergeableExtensions, formatMergeableExtensions } from '../util/mergeableExtensions';
import { LoginFlowV2 } from '../auth/LoginFlowV2';
import { friendlyNetworkError } from '../network/errorMessages';
import { LoginUrlModal } from '../ui/LoginUrlModal';
import { checkReachability, checkWebdavBase, basicAuthHeader } from '../network/ConnectionTester';
import { verifyAppPassword, AppPasswordRejectedError } from '../auth/verifyCredentials';
import { normalizeExcludedFolder } from '../util/excludedFolders';
import { normalizeExcludedFile } from '../util/excludedFiles';
import { parseExcludedExtensions, formatExcludedExtensions } from '../util/excludedExtensions';
import { normalizeNumericInput } from '../util/numericInput';
import {
  buildSettingDefinitions,
  type NumberSliderOptions,
  type SettingDefinitionsHost,
} from './settingDefinitions';

// Feature 077: this tab is now an adapter, not a UI.
//
// The rows themselves live in settingDefinitions.ts as data, because Obsidian 1.13.0 builds the
// settings SEARCH INDEX from `getSettingDefinitions()` and from nothing else — an imperative
// `display()` renders a screen that search cannot see. `display()` is deleted rather than kept as a
// fallback: it is only called when the definitions come back empty (obsidian.d.ts:6633), so keeping
// it would mean maintaining the whole screen twice for a case that raising minAppVersion to 1.13.0
// already rules out.
//
// What remains here is what genuinely needs the App: reading and writing the plugin's storage, the
// login flow, and the handful of rows that draw themselves.

/** Default secret ID in SecretStorage (users can pick a different ID via "Link…"). */
const DEFAULT_PASSWORD_SECRET_ID = 'obsidian-nextcloudsync-password';
/** Key under which older versions stored the password in localStorage (for migration). */
const LEGACY_CREDENTIALS_KEY = 'obsidian-nextcloudsync-password';

export class NextcloudSyncSettingTab extends PluginSettingTab implements SettingDefinitionsHost {
  constructor(app: App, private readonly plugin: ObsidianNextcloudsync) {
    super(app, plugin);
  }

  // ── SettingDefinitionsHost: state the predicates read ──────────────────────

  get settings(): DavSyncSettings { return this.plugin.settings; }
  get isMobile(): boolean { return Platform.isMobile; }
  get isIosApp(): boolean { return Platform.isIosApp; }
  get configDir(): string { return this.app.vault.configDir; }
  get vaultName(): string { return this.app.vault.getName(); }

  /**
   * Server URL, username and a stored app password are all present.
   *
   * Requires a non-empty password STRING: loadLocalStorage returns '' for a missing key, and
   * `'' != null` is true, so a bare null check would wrongly report "ready".
   */
  get isSignedIn(): boolean {
    const s = this.plugin.settings;
    const pw = loadAppPassword(this.app, s.passwordSecretId);
    return s.serverUrl.trim().length > 0
      && s.username.trim().length > 0
      && typeof pw === 'string' && pw.length > 0;
  }

  // ── PluginSettingTab: the declarative contract ─────────────────────────────

  getSettingDefinitions(): SettingDefinitionItem[] {
    return buildSettingDefinitions(this);
  }

  /**
   * Imperative fallback for Obsidian engines older than 1.13.0 (the HarmonyOS ports such as
   * OHSidian ship 1.12.7). 1.13+ renders `getSettingDefinitions()` itself and never calls this;
   * older engines have no declarative settings API, so `display()` is the only way their settings
   * tab shows anything. Both paths walk the SAME definitions, so a row can never exist on one
   * engine and not the other. This is the documented use of `display()` (obsidian.d.ts: "Only
   * implement display() as a fallback for plugins that need to support Obsidian versions older
   * than 1.13.0"). ESLint flags this method as deprecated by design — it IS the compatibility
   * path, and 1.13+ never calls it.
   */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    for (const def of this.getSettingDefinitions()) {
      if (!isSettingGroup(def)) continue;
      if (def.visible === false || (typeof def.visible === 'function' && !def.visible())) continue;
      const group = new SettingGroup(containerEl);
      if (def.heading) group.setHeading(def.heading);
      (def.items ?? []).forEach((item, index) => this.drawDefinitionItem(group, item, index));
    }
  }

  /** Draw one definition row imperatively — the counterpart of the declarative renderer. */
  private drawDefinitionItem(group: SettingGroup, item: SettingGroupItem, index: number): void {
    if (item.visible === false || (typeof item.visible === 'function' && !item.visible())) return;
    const setting = new Setting(group.listEl).setName(item.name);
    if (typeof item.desc === 'string' && item.desc) setting.setDesc(item.desc);
    if ('render' in item && item.render) { item.render(setting, group); return; }
    if ('control' in item && item.control) { this.drawControl(setting, item.control); return; }
    if ('action' in item && item.action) {
      const action = item.action;
      setting.addExtraButton((btn) => btn
        .setIcon('trash')
        .setTooltip('Remove')
        .onClick(() => action(setting.settingEl, index)));
    }
  }

  /**
   * Draw a `control` row with the pre-1.13 components. Values resolve through the same
   * get/setControlValue pair the declarative renderer uses, so storage behaviour is identical
   * (including the auto-sync timer re-arm on `syncIntervalMinutes`).
   */
  private drawControl(setting: Setting, control: SettingControl): void {
    const disabled = typeof control.disabled === 'function' ? control.disabled() : control.disabled === true;
    switch (control.type) {
      case 'toggle':
        setting.addToggle((toggle) => toggle
          .setValue((this.getControlValue(control.key) ?? control.defaultValue) === true)
          .setDisabled(disabled)
          .onChange((value) => { void this.setControlValue(control.key, value); }));
        break;
      case 'text': {
        const stored = this.getControlValue(control.key) ?? control.defaultValue;
        setting.addText((text) => text
          .setPlaceholder(control.placeholder ?? '')
          .setValue(typeof stored === 'string' ? stored : '')
          .setDisabled(disabled)
          .onChange((value) => { void this.setControlValue(control.key, value); }));
        break;
      }
      case 'number':
        setting.addText((text) => {
          const stored = this.getControlValue(control.key) ?? control.defaultValue;
          text
            .setPlaceholder(control.placeholder ?? '')
            .setValue(typeof stored === 'number' ? String(stored) : '')
            .setDisabled(disabled);
          // Commit on change (blur/Enter), not per keystroke — same rule as the slider rows.
          text.inputEl.addEventListener('change', () => {
            const fallback = typeof stored === 'number' ? stored : 0;
            const value = normalizeNumericInput(
              text.inputEl.value,
              control.min ?? Number.NEGATIVE_INFINITY,
              control.max ?? Number.POSITIVE_INFINITY,
              fallback,
            );
            text.setValue(String(value));
            void this.setControlValue(control.key, value);
          });
        });
        break;
      case 'dropdown': {
        const stored = this.getControlValue(control.key) ?? control.defaultValue;
        setting.addDropdown((dropdown) => dropdown
          .addOptions(control.options)
          .setValue(typeof stored === 'string' ? stored : '')
          .setDisabled(disabled)
          .onChange((value) => { void this.setControlValue(control.key, value); }));
        break;
      }
      default:
        // No other control type is used by buildSettingDefinitions(); a future one must be added
        // here too, or it would render as an empty row on pre-1.13.
        setting.addText((text) => text.setValue(`Unsupported control: ${control.type}`).setDisabled(true));
    }
  }

  /**
   * Rebuild the row set after a structural change. 1.13+ owns the definitions and only needs
   * `update()`; older engines have neither `update()` nor `refreshDomState()`, so re-run display().
   */
  private refreshSettings(): void {
    // Captured through a structural type so the 1.13-only `update()` is never referenced as a
    // known member: on engines without it the call would throw. The feature check IS the guard.
    const maybeUpdate = (this as unknown as { update?: () => void }).update;
    if (typeof maybeUpdate === 'function') maybeUpdate.call(this);
    else this.display();
  }

  /**
   * Read a control's value out of the plugin's own storage.
   *
   * Resolved by key path rather than by a per-row getter, so a `key` cannot drift away from its
   * stored value without the layer-a integrity check noticing. Dotted keys address nested values
   * (`configSync.bookmarks`).
   */
  getControlValue(key: string): unknown {
    return key.split('.').reduce<unknown>(
      (obj, seg) => (obj == null ? undefined : (obj as Record<string, unknown>)[seg]),
      this.plugin.settings as unknown,
    );
  }

  /** Persist a control's value, mirroring getControlValue's key-path resolution. */
  async setControlValue(key: string, value: unknown): Promise<void> {
    const path = key.split('.');
    const last = path.pop()!;
    const target = path.reduce<Record<string, unknown>>(
      (obj, seg) => obj[seg] as Record<string, unknown>,
      this.plugin.settings as unknown as Record<string, unknown>,
    );
    target[last] = value;
    await this.plugin.saveSettings();
    // Re-arm the auto-sync timer immediately so a new interval takes effect without a reload.
    if (key === 'syncIntervalMinutes') this.plugin.applyAutoSyncInterval();
  }

  // ── SettingDefinitionsHost: actions ────────────────────────────────────────

  runSyncNow(): unknown { return this.plugin.runSyncNow(); }
  runRemoteMirror(): unknown { return this.plugin.runRemoteMirror(); }
  resetVaultIndex(): unknown { return this.plugin.resetVaultIndex(); }
  openSyncStatus(): unknown { return this.plugin.openSyncStatus(); }
  startLoginFlow(): unknown { return this.runLoginFlow(); }

  /** Effective WebDAV target (Server URL + vault folder), shown read-only. */
  syncTargetUrl(): string {
    const base = this.plugin.settings.serverUrl.trim().replace(/\/+$/, '');
    if (!base) return '(enter the Server URL above)';
    return `${base}/${this.app.vault.getName()}`;
  }

  async addExcludedFolder(raw: string): Promise<void> {
    const norm = normalizeExcludedFolder(raw);
    if (!norm) { new Notice('Enter a folder path inside the vault.'); return; }
    const list = this.plugin.settings.excludedFolders ?? [];
    if (list.includes(norm)) { new Notice(`"${norm}" is already excluded.`); return; }
    this.plugin.settings.excludedFolders = [...list, norm];
    await this.plugin.saveSettings();
    // The row set itself changed, so refreshDomState() is not enough — update() rebuilds it.
    this.refreshSettings();
  }

  async removeExcludedFolder(folder: string): Promise<void> {
    this.plugin.settings.excludedFolders =
      (this.plugin.settings.excludedFolders ?? []).filter((f) => f !== folder);
    await this.plugin.saveSettings();
    this.refreshSettings();
  }

  async addExcludedFile(raw: string): Promise<void> {
    const norm = normalizeExcludedFile(raw);
    if (!norm) { new Notice('Enter a vault-relative file path, e.g. AGENTS.md'); return; }
    const list = this.plugin.settings.excludedFiles ?? [];
    if (list.includes(norm)) { new Notice(`"${norm}" is already excluded.`); return; }
    this.plugin.settings.excludedFiles = [...list, norm];
    await this.plugin.saveSettings();
    this.refreshSettings();
  }

  async removeExcludedFile(file: string): Promise<void> {
    this.plugin.settings.excludedFiles =
      (this.plugin.settings.excludedFiles ?? []).filter((f) => f !== file);
    await this.plugin.saveSettings();
    this.refreshSettings();
  }

  async addSyncOnlyFolder(raw: string): Promise<void> {
    const norm = normalizeExcludedFolder(raw);
    if (!norm) { new Notice('Enter a folder path inside the vault.'); return; }
    const list = this.plugin.settings.syncOnlyFolders ?? [];
    if (list.includes(norm)) { new Notice(`"${norm}" is already in the sync-only list.`); return; }
    this.plugin.settings.syncOnlyFolders = [...list, norm];
    await this.plugin.saveSettings();
    this.refreshSettings();
  }

  async removeSyncOnlyFolder(folder: string): Promise<void> {
    this.plugin.settings.syncOnlyFolders =
      (this.plugin.settings.syncOnlyFolders ?? []).filter((f) => f !== folder);
    await this.plugin.saveSettings();
    this.refreshSettings();
  }

  async addLazyAttachmentFolder(raw: string): Promise<void> {
    const spec = raw.trim();
    if (!spec) { new Notice('Enter a folder name, vault path, or @Obsidian.'); return; }
    const list = this.plugin.settings.lazyAttachmentFolders ?? [];
    if (list.includes(spec)) { new Notice(`"${spec}" is already in the list.`); return; }
    this.plugin.settings.lazyAttachmentFolders = [...list, spec];
    await this.plugin.saveSettings();
    this.refreshSettings();
  }

  async removeLazyAttachmentFolder(spec: string): Promise<void> {
    this.plugin.settings.lazyAttachmentFolders =
      (this.plugin.settings.lazyAttachmentFolders ?? []).filter((f) => f !== spec);
    await this.plugin.saveSettings();
    this.refreshSettings();
  }

  // ── SettingDefinitionsHost: rows that draw themselves ──────────────────────

  /** Banner, help paragraph, divider or caution block. Carries no control. */
  renderNotice(setting: Setting, text: string, cls?: string): void {
    setting.settingEl.empty();
    setting.settingEl.addClass('setting-item-description');
    if (cls) setting.settingEl.addClass(cls);
    setting.settingEl.setText(text);
  }

  /** A value the user cannot edit, shown so they can confirm it. */
  renderReadOnly(setting: Setting, value: string, cls?: string): void {
    setting.addText((text) => text.setValue(value).setDisabled(true));
    if (cls) setting.descEl.addClass(cls);
  }

  /** The Login Flow v2 URL waiting for approval, or null (drives the persistent URL row). */
  private loginUrlPending: string | null = null;

  pendingLoginUrl(): string | null {
    return this.loginUrlPending;
  }

  /**
   * The pending login URL as a persistent row below "Log in via browser". Unlike the one-shot
   * modal, it survives app switches: the user can go open the URL in any browser (or another
   * device) and come back to copy it again. The input stays ENABLED on purpose — a disabled
   * input cannot be long-pressed → Select All → Copied on mobile; edits are simply ignored.
   */
  renderLoginUrl(setting: Setting): void {
    const url = this.loginUrlPending;
    if (!url) return;
    setting.addText((text) => text.setValue(url));
    setting.addButton((btn) => btn
      .setButtonText('Copy URL')
      .setCta()
      .onClick(async () => {
        try {
          await navigator.clipboard.writeText(url);
        } catch {
          // Legacy fallback for webviews without the async clipboard API: a focused, selected
          // input is what execCommand copies.
          const input = setting.controlEl.querySelector('input');
          if (input) {
            input.focus();
            input.select();
            document.execCommand('copy');
          }
        }
        new Notice('📋 Login URL copied to clipboard', 4000);
      }));
  }

  /**
   * The app password. Stored in Obsidian's encrypted Secret Storage via SecretComponent; only the
   * secret's reference ID is kept in data.json, and the declarative control set has no secret type.
   */
  renderAppPassword(setting: Setting): void {
    setting.addComponent((el) => new SecretComponent(this.app, el)
      .setValue(this.plugin.settings.passwordSecretId || DEFAULT_PASSWORD_SECRET_ID)
      .onChange(async (secretId) => {
        this.plugin.settings.passwordSecretId = secretId;
        await this.plugin.saveSettings();
        // Sign-in state gates the banner's visibility and "Sync now", so rebuild.
        this.refreshSettings();
      }));
  }

  /** Comma-separated extension list; stored as string[], so it needs a parse/format round-trip. */
  renderExtensionList(setting: Setting): void {
    setting.addText((text) => text
      .setPlaceholder('Comma-separated extensions')
      .setValue(formatMergeableExtensions(this.plugin.settings.autoMergeFileTypes))
      .onChange(async (value) => {
        this.plugin.settings.autoMergeFileTypes = parseMergeableExtensions(value);
        await this.plugin.saveSettings();
      }));
  }

  /**
   * Comma-separated excluded-extension field (YANC fork). Same round-trip as the merge-type list:
   * the stored value is `string[]`, the field is text. Parsing on every keystroke is safe because
   * invalid fragments are dropped instead of aborting the list, so a half-typed "j" never wipes the
   * entries after it.
   */
  renderExcludedExtensions(setting: Setting): void {
    setting.addText((text) => text
      .setPlaceholder('js, exe, *.dmg')
      .setValue(formatExcludedExtensions(this.plugin.settings.excludedExtensions))
      .onChange(async (value) => {
        this.plugin.settings.excludedExtensions = parseExcludedExtensions(value);
        await this.plugin.saveSettings();
      }));
  }

  /**
   * Folder picker that appends to the excluded list.
   *
   * Uses the built-in folder suggester's filter rather than the plugin's former custom
   * AbstractInputSuggest subclass, which this feature deletes: `SettingFolderControl.filter`
   * (obsidian.d.ts:6349) does the same job with none of the code.
   */
  renderAddExcludedFolder(setting: Setting): void {
    let input: TextComponent | null = null;
    setting.addText((text) => {
      input = text;
      text.setPlaceholder('Example: attachments/large media');
    });
    setting.addButton((btn) => btn
      .setButtonText('Add')
      .setCta()
      .onClick(() => { void this.addExcludedFolder(input?.getValue() ?? ''); }));
  }

  renderAddExcludedFile(setting: Setting): void {
    let input: TextComponent | null = null;
    setting.addText((text) => {
      input = text;
      text.setPlaceholder('Example: AGENTS.md');
    });
    setting.addButton((btn) => btn
      .setButtonText('Add')
      .setCta()
      .onClick(() => { void this.addExcludedFile(input?.getValue() ?? ''); }));
  }

  renderAddSyncOnlyFolder(setting: Setting): void {
    let input: TextComponent | null = null;
    setting.addText((text) => {
      input = text;
      text.setPlaceholder('Example: work notes');
    });
    setting.addButton((btn) => btn
      .setButtonText('Add')
      .setCta()
      .onClick(() => { void this.addSyncOnlyFolder(input?.getValue() ?? ''); }));
  }

  /**
   * Text field + Add button for a lazy-attachment folder spec. A spec can be a plain folder name
   * (matches at any depth), a vault-relative path, or the literal `@obsidian`.
   */
  renderAddLazyAttachmentFolder(setting: Setting): void {
    let input: TextComponent | null = null;
    setting.addText((text) => {
      input = text;
      text.setPlaceholder('Files  |  attachments/img  |  @Obsidian');
    });
    setting.addButton((btn) => btn
      .setButtonText('Add')
      .setCta()
      .onClick(() => { void this.addLazyAttachmentFolder(input?.getValue() ?? ''); }));
  }

  /**
   * A slider plus an editable numeric input (spec 036).
   *
   * The pair exists because the slider's coarse step puts some values out of reach on touch, and an
   * off-grid default cannot be re-selected once moved. `SettingSliderControl` offers no companion
   * input, so this row stays imperative rather than losing the affordance.
   */
  renderNumberSlider(setting: Setting, opts: NumberSliderOptions): void {
    const numInput = setting.controlEl.createEl('input', {
      type: 'number',
      cls: 'ncs-slider-num',
      attr: { 'aria-label': setting.nameEl.textContent ?? '' },
    });
    numInput.min = String(opts.min);
    numInput.max = String(opts.max);
    numInput.step = '1'; // precise: any integer in range, independent of the slider's coarse step
    numInput.value = String(opts.get());

    let sliderRef: SliderComponent | undefined;
    setting.addSlider((slider) => {
      sliderRef = slider;
      slider
        .setLimits(opts.min, opts.max, opts.step)
        .setValue(opts.get())
        .onChange(async (value) => {
          opts.set(value);
          numInput.value = String(value);
          await this.plugin.saveSettings();
          await opts.apply?.();
        });
    });

    // Commit on blur/Enter, NOT per keystroke (spec 036 FR-010), so typing "25" is not clamped on
    // the intermediate "2". Invalid input reverts to the last value.
    numInput.addEventListener('change', () => {
      void (async () => {
        const value = normalizeNumericInput(numInput.value, opts.min, opts.max, opts.get());
        opts.set(value);
        numInput.value = String(value);
        sliderRef?.setValue(value);
        await this.plugin.saveSettings();
        await opts.apply?.();
      })();
    });
  }

  // ── Login flow ─────────────────────────────────────────────────────────────

  /**
   * Run Login Flow v2 and, on success, set the username and app password.
   * The password goes to SecretStorage and is never saved in plaintext in data.json (FR-002).
   */
  private async runLoginFlow(): Promise<void> {
    void this.plugin.logger.log('login: "Log in via browser" clicked');
    const serverUrl = this.plugin.settings.serverUrl.trim();
    if (!serverUrl) {
      void this.plugin.logger.log('login: aborted — server URL empty');
      new Notice('Please enter the server URL first.');
      return;
    }
    const serverBaseUrl = serverUrl.replace(/\/remote\.php.*$/, '').replace(/\/$/, '');

    try {
      void this.plugin.logger.log('login: start() POST →');
      const init = await LoginFlowV2.start(serverBaseUrl);
      void this.plugin.logger.log('login: start() ok (loginUrl received)');
      // Park the URL in the settings UI while the flow waits: the persistent row below the login
      // button (and, on mobile, the modal) can then be used at ANY time to copy it — not only in
      // the moment. Cleared in the finally below once the flow ends either way.
      this.loginUrlPending = init.loginUrl;
      this.refreshSettings();
      const opened = window.open(init.loginUrl, '_blank');
      void this.plugin.logger.log(`login: window.open → ${opened ? 'opened' : 'BLOCKED (returned null)'}`);
      if (Platform.isMobile || !opened) {
        // Mobile: always hand the URL over in a modal. Some mobile webviews (HarmonyOS) return a
        // truthy-but-useless value from window.open and never show a browser, so the return value
        // cannot be trusted there — the modal (Copy URL / Open in browser buttons) is the primary
        // handover UI, not just a fallback. Desktop keeps the null-check fallback only.
        // Login Flow v2 approval is server-side, so the URL works in ANY browser on ANY device:
        // whoever polls the matching token — this device, already polling — receives the app
        // password. Hand the URL over instead of leaving a silent 3-minute wait.
        void this.handOverLoginUrl(init.loginUrl);
      }
      new Notice('Waiting for browser approval… (up to 3 minutes)', 8000);

      void this.plugin.logger.log('login: polling started');
      const result = await LoginFlowV2.poll(init);
      void this.plugin.logger.log(`login: poll finished — status=${result.status}`);
      if (result.status === 'success') {
        // Verify the freshly issued app password before storing it. Nextcloud's Login Flow docs
        // ("Login name vs. email login") are explicit that the returned loginName may be an email
        // address, and building /remote.php/dav/files/<email>/ from that yields a path the server
        // never matches — the failure then surfaces much later as an empty or 404 sync rather
        // than as a sign-in problem. Checking now also means a credential the server refuses is
        // never written to Secret Storage.
        let uid = result.loginName;
        try {
          const verified = await verifyAppPassword(serverBaseUrl, result.loginName, result.appPassword);
          uid = verified.uid;
          void this.plugin.logger.log(`login: credential verified — uid=${verified.uid}`);
        } catch (err) {
          if (err instanceof AppPasswordRejectedError) {
            // Definitive: the server answered and refused. Storing this would leave the user
            // signed-in-but-broken, so report and stop.
            void this.plugin.logger.log(`login: credential REJECTED (${err.status})`, 'error');
            new Notice('❌ The server rejected the app password that was just issued. Nothing was saved — please try signing in again.', 12000);
            return;
          }
          // A transport failure is NOT a verdict on the credential. Keep it (the sync will prove it
          // either way) but say so, rather than silently downgrading to a guessed uid.
          void this.plugin.logger.log(`login: credential check skipped — ${(err as Error).message}`, 'error');
          new Notice(`⚠️ Signed in, but the credential could not be verified (${friendlyNetworkError(err)}). If the first sync finds nothing, re-enter your username.`, 12000);
        }
        this.plugin.settings.username = uid;
        saveAppPassword(this.app, DEFAULT_PASSWORD_SECRET_ID, result.appPassword);
        this.plugin.settings.passwordSecretId = DEFAULT_PASSWORD_SECRET_ID;
        await this.plugin.saveSettings();
        await this.plugin.initSyncEngine();
        new Notice(`✅ Logged in as ${uid}`, 6000);
        // Sign-in state changes which rows are visible, so the definitions must be rebuilt —
        // refreshDomState() only re-evaluates predicates against the rows already rendered.
        this.refreshSettings();
      } else if (result.status === 'timeout') {
        new Notice('⏱️ login timed out. Please try again.', 6000);
      } else if (result.status === 'error') {
        // Sustained transport failures while polling (mobile socket storms). The approval itself
        // usually landed on the server; only the polling connection died, so the message points at
        // the manual app-password fallback instead of claiming the server rejected the login.
        void this.plugin.logger.log(`login: poll transport error — ${result.reason}`, 'error');
        new Notice(
          `❌ Lost connection while waiting for approval (${friendlyNetworkError(result.reason)}). ` +
          'Your approval may already have registered — sign in with an app password: enter your username, ' +
          'paste the password (Settings → Security → Devices & Sessions on the server), then press "Test connection".',
          12000,
        );
      } else {
        new Notice('This server does not support login flow. Please enter an app password manually.', 8000);
      }
    } catch (err) {
      void this.plugin.logger.log(`login: ERROR — ${(err as Error).message}`, 'error');
      if (err instanceof LoginFlowError && err.reason === 'unsupported') {
        new Notice('This server does not support login flow. Please enter an app password manually.', 8000);
      } else {
        new Notice(`❌ Login failed: ${friendlyNetworkError(err)}`, 12000);
      }
    } finally {
      // The flow ended (approved, timed out, or failed): the parked URL is stale either way.
      if (this.loginUrlPending !== null) {
        this.loginUrlPending = null;
        this.refreshSettings();
      }
    }
  }

  /**
   * The browser never opened (window.open was blocked): hand the login URL to the user in a modal.
   *
   * A Notice cannot carry a selectable URL on mobile, and the pre-emptive clipboard write used to
   * fail anyway — by the time it ran, the tap's user activation had expired across the awaited
   * start() round-trip. The modal instead offers a selectable text field plus Copy / Open buttons
   * whose click gestures are fresh. Either way the approval itself can happen on another device:
   * the app password is delivered to this device's poll, not to the browser that approved.
   */
  private handOverLoginUrl(loginUrl: string): void {
    new LoginUrlModal(this.app, loginUrl).open();
  }

  /**
   * Three-stage connection diagnostic behind the "Test connection" row.
   *
   * Stage 1 is deliberately unauthenticated (`/status.php`): one HTTP response of any kind proves DNS,
   * TCP, TLS and HTTP all work, which is the only way to tell "the network path is interfering"
   * (SSLHandshakeException / socket reset — no status code ever arrives) apart from "the server is
   * there and rejected you" (stage 2 answers 401). Reporting those as one failure is what made the
   * mobile login problem undiagnosable: the user could not tell a proxy from a wrong password.
   *
   * Stage 2 then builds a real client, which authenticates and reports the negotiated WebDAV target.
   *
   * Stage 3 PROPFINDs the configured Server URL itself, because neither of the first two stages can
   * see a wrong one: their URLs are derived by stripping `/remote.php/...` off it, so a URL that is
   * not a WebDAV collection still reads as "connection OK". See {@link checkWebdavBase}.
   */
  async testConnection(): Promise<void> {
    const s = this.plugin.settings;
    const password = loadAppPassword(this.app, s.passwordSecretId);
    if (s.serverUrl.trim().length === 0) {
      new Notice('Fill in the server URL first.', 6000);
      return;
    }
    if (!password) {
      new Notice('No app password is stored yet — paste one above first.', 6000);
      return;
    }
    new Notice('Testing connection…', 4000);

    // Stage 1 — is the network path even usable?
    const reach = await checkReachability(s.serverUrl);
    void this.plugin.logger.log(`test-connection: reachability — ${reach.ok ? 'ok' : 'failed'} (${reach.detail})`);
    if (!reach.ok) {
      new Notice(`❌ Cannot reach the server: ${reach.detail}`, 12000);
      return;
    }

    // Stage 2 — the path works, so now the credentials are the only thing left that can be wrong.
    try {
      const { WebDAVFactory } = await import('../network/WebDAVFactory');
      const factory = new WebDAVFactory(this.app, s, password, (m) => void this.plugin.logger.log(`test-connection: ${m}`));
      const { features } = await factory.createClient();
      const where = features.isNextcloud && features.version ? ` (Nextcloud ${features.version})` : '';
      void this.plugin.logger.log(`test-connection: auth ok${where}`);

      // Stage 3 — the credentials are accepted, but is there a WebDAV collection for the sync to talk
      // to? Stages 1 and 2 both derive their URLs by STRIPPING `/remote.php/...` off the Server URL, so
      // a Server URL that is not a WebDAV collection at all — a missing `/files/<user>/` segment, or a
      // bare host — passes both of them. The sync then 404s (or 405s) on every PROPFIND/PUT/REPORT,
      // which is indistinguishable from a broken server unless this stage names it.
      const baseCheck = await checkWebdavBase(s.serverUrl, basicAuthHeader(s.username, password));
      void this.plugin.logger.log(`test-connection: webdav base — ${baseCheck.ok ? 'ok' : 'failed'} (${baseCheck.detail})`);
      if (!baseCheck.ok) {
        new Notice(
          `❌ The server and credentials are fine, but the sync target is not usable: ${baseCheck.detail} `
          + 'Fix the Server URL, then test again.',
          15000,
        );
        return;
      }

      new Notice(`✅ Connection OK — ${reach.detail}; credentials accepted${where}; ${baseCheck.detail}.`, 9000);
    } catch (err) {
      void this.plugin.logger.log(`test-connection: ERROR — ${(err as Error).message}`, 'error');
      const status = err instanceof NetworkError ? err.status : null;
      if (status === 401 || status === 403) {
        // Nextcloud deletes app passwords unused for 365 days, so an expired one is the common case.
        new Notice('❌ The server rejected the app password (401). It may be wrong or expired — generate a new one under the server\'s settings → security → devices & sessions.', 12000);
      } else {
        new Notice(`❌ Connection failed: ${friendlyNetworkError(err)}`, 12000);
      }
    }
  }
}

/**
 * Retrieve the app password from SecretStorage.
 * If secretId is unset or the secret does not exist, fall back to the legacy localStorage value
 * (to avoid breaking migration from older versions).
 */
export function loadAppPassword(app: App, secretId: string): string | null {
  const id = secretId || DEFAULT_PASSWORD_SECRET_ID;
  const secret = app.secretStorage.getSecret(id);
  if (secret) return secret;
  // Migration fallback: use the legacy localStorage value if it remains.
  return app.loadLocalStorage(LEGACY_CREDENTIALS_KEY) as string | null;
}

/**
 * Save the app password to SecretStorage (encrypted; never stored in data.json).
 * Used to store the password obtained via Login Flow v2.
 */
function saveAppPassword(app: App, secretId: string, value: string): void {
  const id = secretId || DEFAULT_PASSWORD_SECRET_ID;
  app.secretStorage.setSecret(id, value);
}

/**
 * Narrow a definition item to a group. `SettingDefinitionItem` is a union whose row variants carry
 * no `type`, so "is it a group" has to be spelled out rather than compared directly.
 */
function isSettingGroup(def: SettingDefinitionItem): def is SettingDefinitionGroup {
  return 'type' in def && (def.type === 'group' || def.type === 'list');
}
