-- Exclusive project database only. No extensions, public.users, or legacy schemas altered.
CREATE TABLE sre_auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  username text NOT NULL,
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin','sre','devops','viewer')),
  active boolean NOT NULL DEFAULT true,
  password_hash text NOT NULL CHECK (password_hash ~ '^\$2[aby]\$(10|11|12|13|14)\$[./A-Za-z0-9]{53}$'),
  auth_version bigint NOT NULL DEFAULT 1 CHECK (auth_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_login timestamptz,
  CHECK (username = lower(btrim(username)) COLLATE "C" AND username ~ '^[a-z0-9][a-z0-9_.@+\-]{2,253}$'),
  CHECK (email = lower(btrim(email)) COLLATE "C" AND email ~ '^[a-z0-9][a-z0-9_.@+\-]{2,253}$')
);
-- One canonical namespace for both aliases: cross-user username/email collisions fail.
CREATE TABLE sre_auth.login_identifiers (
  identifier text COLLATE "C" PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES sre_auth.users(id) ON DELETE CASCADE
);
CREATE FUNCTION sre_auth.sync_identifiers() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, sre_auth AS $$
BEGIN
  DELETE FROM sre_auth.login_identifiers WHERE user_id = NEW.id;
  INSERT INTO sre_auth.login_identifiers(identifier,user_id)
    SELECT DISTINCT v, NEW.id FROM unnest(ARRAY[NEW.email, NEW.username]) AS t(v);
  RETURN NEW;
END $$;
CREATE TRIGGER user_identifiers AFTER INSERT OR UPDATE OF email,username ON sre_auth.users
FOR EACH ROW EXECUTE FUNCTION sre_auth.sync_identifiers();
CREATE FUNCTION sre_auth.user_changed() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, sre_auth AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN RAISE EXCEPTION 'User ID is immutable'; END IF;
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.active IS DISTINCT FROM OLD.active OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.username IS DISTINCT FROM OLD.username THEN
    NEW.auth_version = OLD.auth_version + 1;
  ELSIF NEW.auth_version IS DISTINCT FROM OLD.auth_version THEN
    RAISE EXCEPTION 'Session version is server managed';
  END IF;
  NEW.updated_at = now();
  RETURN NEW;
END $$;
CREATE TRIGGER user_changed BEFORE UPDATE ON sre_auth.users FOR EACH ROW EXECUTE FUNCTION sre_auth.user_changed();
REVOKE ALL ON ALL TABLES IN SCHEMA sre_auth FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA sre_auth FROM PUBLIC;
