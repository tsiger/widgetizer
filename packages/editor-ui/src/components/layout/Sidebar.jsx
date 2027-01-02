import { useState, useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { reportThemeRefreshFailed } from "../../lib/themeUpdateListeners.js";
import useProjectStore, { useDefaultLanguage } from "../../stores/projectStore";
import usePageListStore from "../../stores/pageListStore";
import { getAllPages } from "../../queries/pageManager";
import SidebarMeta from "./SidebarMeta";
import { APP_NAME } from "../../lib/appName";
import { useNavItems } from "../../extension/PluginProvider.jsx";
import { groupNavItems } from "../../extension/builtinNav.js";
import useCollections from "../../hooks/useCollections";
import { resolveLucideIcon } from "../../utils/lucideIcon";
import { openPagePreview } from "../../lib/openSitePreview";
import { isHomeSlug } from "@widgetizer/core/contentAddress";

export default function Sidebar() {
  const { t } = useTranslation();
  const location = useLocation();
  const activeProject = useProjectStore((state) => state.activeProject);
  const hasActiveProject = !!activeProject;
  const defaultLanguage = useDefaultLanguage();
  const [hasPages, setHasPages] = useState(false);
  const pagesVersion = usePageListStore((state) => state.version);
  const { schemas: collectionSchemas } = useCollections();

  // Nav comes from the plugin registry (built-in items + any plugin items). One
  // dynamic nav item per collection type (theme-defined) is spliced into the flat
  // list directly after Pages, then the whole list is bucketed into ordered
  // sections by `group`. Collection items carry a pre-resolved `label`
  // (displayNamePlural) instead of an i18n `labelKey`, and are tagged group "site".
  const navItems = useNavItems();
  const collectionNavItems = (collectionSchemas || []).map((schema) => ({
    id: `collection-${schema.type}`,
    label: schema.displayNamePlural || schema.displayName || schema.type,
    path: `/collections/${schema.type}`,
    icon: resolveLucideIcon(schema.icon),
    requiresProject: true,
    group: "site",
  }));
  const mergedNavItems =
    collectionNavItems.length === 0
      ? navItems
      : (() => {
          const merged = [...navItems];
          const pagesIndex = merged.findIndex((item) => item.id === "pages");
          const insertAt = pagesIndex >= 0 ? pagesIndex + 1 : merged.length;
          merged.splice(insertAt, 0, ...collectionNavItems);
          return merged;
        })();
  const sections = groupNavItems(mergedNavItems);

  useEffect(() => {
    let isCancelled = false;

    if (!hasActiveProject) {
      return undefined;
    }

    async function loadPages() {
      try {
        const pages = await getAllPages();
        if (!isCancelled) {
          setHasPages(pages.length > 0);
        }
      } catch {
        if (!isCancelled) {
          setHasPages(false);
          reportThemeRefreshFailed(activeProject?.id);
        }
      }
    }

    loadPages();

    return () => {
      isCancelled = true;
    };
  }, [hasActiveProject, activeProject?.id, location.pathname, pagesVersion]);

  const canOpenSitePreview = hasActiveProject && hasPages;

  const isActive = (path) => location.pathname === path || location.pathname.startsWith(`${path}/`);

  const linkClass = (path, disabled = false) =>
    `group flex items-center justify-center rounded-sm border p-2 transition-all duration-150 md:justify-start ${
      disabled
        ? "cursor-not-allowed opacity-40"
        : isActive(path)
          ? "border-pink-600 bg-pink-600"
          : "border-slate-700 hover:bg-slate-800 md:border-none"
    } ${disabled ? "" : !isActive(path) ? "text-slate-400 hover:text-white" : "text-white"}`;

  const iconClass = (path, disabled = false) =>
    `flex h-8 w-8 items-center justify-center md:h-4 md:w-4 ${
      disabled
        ? "text-slate-500"
        : isActive(path)
          ? "text-white"
          : "text-slate-400 transition-colors group-hover:text-pink-600"
    }`;

  const navLabelClass = (path, disabled = false) =>
    `ml-1 hidden text-sm md:inline ${
      disabled ? "text-slate-500" : isActive(path) ? "text-white" : "text-slate-300 transition-colors group-hover:text-white"
    }`;

  const openSitePreview = async () => {
    try {
      const pages = await getAllPages();
      // The standalone preview is the default language's site, so pick that
      // language's homepage, slugged "index" or "home".
      const inDefault = pages.filter((p) => (p.language || defaultLanguage) === defaultLanguage);
      const homepage = inDefault.find((p) => isHomeSlug(p.slug)) || inDefault[0];
      if (!homepage) return;
      // Resolve the homepage's standalone preview route and dispatch it (Electron
      // preview window in the desktop app, shared browser tab on the web). The route
      // shape + open mechanics live in openSitePreview.js's single dispatch.
      openPagePreview(homepage.id);
    } catch (error) {
      console.error("Failed to open site preview:", error);
    }
  };

  const handleAction = (actionId) => {
    if (actionId === "openSitePreview") {
      openSitePreview();
    }
  };

  const NavLink = ({ to, children, disabled = false, ...props }) => (
    <Link
      to={disabled ? "#" : to}
      onClick={(e) => {
        if (disabled) {
          e.preventDefault();
        }
      }}
      {...props}
    >
      {children}
    </Link>
  );

  // Nav items declare a label two ways: a `labelKey` (built-in items, run through
  // i18n) or a pre-resolved `label` string (dynamic collection items, whose text
  // is the theme-authored displayNamePlural).
  const resolveLabel = (item) => (item.labelKey ? t(item.labelKey) : item.label);

  // The label's text is hidden in a narrow window, so each item is also named by aria-label.
  const renderNavItem = (item) => {
    const Icon = item.icon;
    const disabled = (item.requiresProject && !hasActiveProject) || (item.action === "openSitePreview" && !canOpenSitePreview);

    // Action items (no path, trigger a function instead)
    if (item.action) {
      const actionClass = `w-full group flex items-center justify-center rounded-sm border p-2 transition-all duration-150 md:justify-start ${
        disabled
          ? "cursor-not-allowed opacity-40 border-transparent"
          : "border-slate-700 hover:bg-slate-800 md:border-none text-slate-400 hover:text-white cursor-pointer"
      }`;

      return (
        <li key={item.id}>
          <button
            type="button"
            onClick={() => !disabled && handleAction(item.action)}
            className={actionClass}
            disabled={disabled}
            aria-label={resolveLabel(item)}
          >
            <div className={iconClass("__none__", disabled)}>
              <Icon size={20} />
            </div>
            <span className={navLabelClass("__none__", disabled)}>{resolveLabel(item)}</span>
          </button>
        </li>
      );
    }

    return (
      <li key={item.id}>
        <NavLink to={item.path} className={linkClass(item.path, disabled)} disabled={disabled} aria-label={resolveLabel(item)}>
          <div className={iconClass(item.path, disabled)}>
            <Icon size={20} />
          </div>
          <span className={navLabelClass(item.path, disabled)}>{resolveLabel(item)}</span>
        </NavLink>
      </li>
    );
  };

  const renderSection = (section) => (
    <div key={section.id} className="mb-4 border-b border-slate-800 pb-4">
      {section.titleKey && <h3 className="ml-2 mb-2 hidden text-xs font-bold uppercase text-slate-500 md:block">{t(section.titleKey)}</h3>}
      <ul className="space-y-2 md:space-y-1">{section.items.map(renderNavItem)}</ul>
    </div>
  );

  return (
    <div className="fixed left-0 top-0 flex h-screen w-[72px] flex-col overflow-y-auto bg-slate-900 text-white md:w-[var(--sidebar-width)]">
      <div className="grow px-2 pb-2 md:px-[var(--shell-inset)]">
        <div className="mb-4 py-0 pb-2 md:pb-4 md:pt-[var(--shell-inset)]">
          <div className="hidden pt-1 md:block">
            <img src="/widgetizer_logo.svg" alt={APP_NAME} className="h-auto w-[var(--sidebar-logo-width)]" />
          </div>
          <img src="/widgetizer_symbol.svg" alt={APP_NAME} className="mx-auto h-12 w-12 md:hidden" />
        </div>

        {sections.map(renderSection)}
      </div>

      <div className="px-2 pb-4 md:px-[var(--shell-inset)]">
        <SidebarMeta />
      </div>
    </div>
  );
}
