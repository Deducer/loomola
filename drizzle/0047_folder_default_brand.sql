-- Defaults apply at filing time only. No backfill or change to sharing settings.
ALTER TABLE public.folders ADD COLUMN default_brand_profile_id uuid
  REFERENCES public.brand_profiles(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE FUNCTION public.check_folder_brand_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.default_brand_profile_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.brand_profiles
    WHERE id = NEW.default_brand_profile_id AND owner_id = NEW.owner_id
  ) THEN
    RAISE EXCEPTION 'Folder brand unavailable' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER check_folder_brand_owner
BEFORE INSERT OR UPDATE OF default_brand_profile_id, owner_id ON public.folders
FOR EACH ROW EXECUTE FUNCTION public.check_folder_brand_owner();
--> statement-breakpoint
-- Legacy writers may set folder_id before (or without) inserting a membership.
-- Promoting an existing membership to primary is not a new filing.
CREATE FUNCTION public.apply_primary_folder_brand() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.folder_id IS NOT DISTINCT FROM NEW.folder_id OR EXISTS (
    SELECT 1 FROM public.media_folder_assignments
    WHERE media_object_id = NEW.id AND folder_id = NEW.folder_id
  )) THEN
    RETURN NEW;
  END IF;
  SELECT b.id INTO NEW.brand_profile_id
  FROM public.folders f JOIN public.brand_profiles b ON b.id = f.default_brand_profile_id
  WHERE f.id = NEW.folder_id AND f.owner_id = NEW.owner_id AND b.owner_id = NEW.owner_id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER apply_primary_folder_brand
BEFORE INSERT OR UPDATE OF folder_id ON public.media_objects
FOR EACH ROW WHEN (NEW.type = 'video' AND NEW.folder_id IS NOT NULL AND NEW.brand_profile_id IS NULL)
EXECUTE FUNCTION public.apply_primary_folder_brand();
--> statement-breakpoint
-- AFTER INSERT skips ON CONFLICT DO NOTHING. The conditional UPDATE locks the
-- video and rechecks the null brand after a concurrent filing completes.
CREATE FUNCTION public.apply_assigned_folder_brand() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.media_objects AS m SET brand_profile_id = b.id
  FROM public.folders f JOIN public.brand_profiles b ON b.id = f.default_brand_profile_id
  WHERE f.id = NEW.folder_id AND f.owner_id = NEW.owner_id AND b.owner_id = NEW.owner_id
    AND m.id = NEW.media_object_id AND m.owner_id = NEW.owner_id
    AND m.type = 'video' AND m.brand_profile_id IS NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER apply_assigned_folder_brand
AFTER INSERT ON public.media_folder_assignments
FOR EACH ROW EXECUTE FUNCTION public.apply_assigned_folder_brand();
