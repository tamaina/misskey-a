This package contains build-time utilities (logger and exhaustiveness assertion).

The main frontend's legacy i18n build guard and its detection code live in
packages/frontend/lib. They inspect generated JavaScript without changing it.
Locale catalogs, fallback resolution, types, and versioned locale JSON used by
the Service Worker and boot loader are provided by packages/i18n.
