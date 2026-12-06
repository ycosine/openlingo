/**
 * Right-click entry points: translate just the selection, or toggle / clear
 * the page translation without opening the popup.
 */

const MENU_SELECTION = 'openlingo-translate-selection';
const MENU_PAGE = 'openlingo-translate-page';
const MENU_RESTORE = 'openlingo-restore-page';

const createMenus = (): void => {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SELECTION,
      title: chrome.i18n.getMessage('menuTranslateSelection') || 'Translate selection',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: chrome.i18n.getMessage('menuTranslatePage') || 'Translate this page / show original',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_RESTORE,
      title: chrome.i18n.getMessage('menuRemoveTranslations') || 'Remove translations',
      contexts: ['page', 'selection'],
    });
  });
};

const messageFor = (info: chrome.contextMenus.OnClickData): Record<string, unknown> | null => {
  if (info.menuItemId === MENU_SELECTION) return { type: 'TR_SELECTION_TRANSLATE', text: info.selectionText ?? '' };
  if (info.menuItemId === MENU_PAGE) return { type: 'TR_PAGE_TOGGLE' };
  if (info.menuItemId === MENU_RESTORE) return { type: 'TR_PAGE_RESTORE' };
  return null;
};

export const registerContextMenus = (): void => {
  if (!chrome.contextMenus) return;
  // Menus persist across service-worker restarts; (re)create them on install,
  // update and browser start.
  chrome.runtime.onInstalled.addListener(createMenus);
  chrome.runtime.onStartup.addListener(createMenus);

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    const message = messageFor(info);
    if (!message || tab?.id === undefined) return;
    // The content script runs in the top frame only.
    chrome.tabs.sendMessage(tab.id, message, { frameId: 0 }).catch(() => {
      // Restricted page (chrome://, web store) or content script not loaded.
    });
  });
};
