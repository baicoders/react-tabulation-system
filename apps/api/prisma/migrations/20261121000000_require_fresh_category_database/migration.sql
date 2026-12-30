DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Round") THEN
    RAISE EXCEPTION 'Category-first setup requires a fresh database. Keep the existing database for reference.';
  END IF;
END $$;
