-- Реш. 24–26: местен вариант (без Docker), печат от сървъра, време за поръчване, тема на киоска.
ALTER TABLE locations
  -- Един ПИН за обекта: с него таблет в мрежата избира ролята си. NULL = само с код от админа (облачен вариант).
  ADD COLUMN tablet_pin text CHECK (tablet_pin ~ '^[0-9]{6}$'),
  -- Принтер: мрежов (адрес) или инсталиран на компютъра със сървъра (Windows, напр. USB).
  ADD COLUMN printer_kind text NOT NULL DEFAULT 'network' CHECK (printer_kind IN ('network', 'windows')),
  ADD COLUMN printer_name text CHECK (length(printer_name) BETWEEN 1 AND 200),
  -- По него принтерът се намира отново, ако DHCP му смени адреса.
  ADD COLUMN printer_mac text CHECK (printer_mac ~ '^[0-9a-f]{12}$'),
  -- „raster“ = бележката е картинка: кирилицата не зависи от кодовата таблица на принтера.
  ADD COLUMN printer_mode text NOT NULL DEFAULT 'raster' CHECK (printer_mode IN ('raster', 'text')),
  ADD COLUMN printer_width smallint NOT NULL DEFAULT 80 CHECK (printer_width IN (58, 80)),
  -- На колко секунди се сменя QR кодът (важат текущият и предишният).
  ADD COLUMN qr_period_seconds smallint NOT NULL DEFAULT 60 CHECK (qr_period_seconds IN (30, 60, 120, 300)),
  -- Колко минути след сканиране може да се изпрати поръчка.
  ADD COLUMN order_window_minutes smallint NOT NULL DEFAULT 2 CHECK (order_window_minutes BETWEEN 1 AND 30),
  ADD COLUMN kiosk_theme text NOT NULL DEFAULT 'light' CHECK (kiosk_theme IN ('light', 'tiles'));

-- До кога тази сесия може да поръча. Самата сесия живее по-дълго, за да може клиентът да следи и откаже поръчката.
ALTER TABLE customer_sessions ADD COLUMN order_until timestamptz;
UPDATE customer_sessions SET order_until = expires_at;
ALTER TABLE customer_sessions ALTER COLUMN order_until SET NOT NULL;

ALTER TABLE devices ADD COLUMN app_version text CHECK (length(app_version) <= 40);

-- Пробна поръчка от „Помощник“: не влиза в отчетите и се изтрива след пробата.
ALTER TABLE orders ADD COLUMN is_test boolean NOT NULL DEFAULT false;
