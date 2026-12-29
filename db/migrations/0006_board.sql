-- Реш. 23: настройки на таблото за клиенти по обект.
ALTER TABLE locations
  -- Колко време готовият номер стои на таблото (кухнята го вижда, докато не е „Взета“).
  ADD COLUMN board_ready_minutes smallint NOT NULL DEFAULT 1 CHECK (board_ready_minutes BETWEEN 1 AND 30),
  -- Колко готови номера се виждат едновременно: 3 (по подразбиране), 6 или 9.
  ADD COLUMN board_ready_max smallint NOT NULL DEFAULT 3 CHECK (board_ready_max IN (3, 6, 9));
