-- Create Profiles Table
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
  email text,
  first_name text,
  gender text,
  vote_preference text DEFAULT 'everyone',
  avatar_url text,
  latitude double precision,
  longitude double precision,
  state text,
  elo double precision NOT NULL DEFAULT 1200.0,
  votes_cast integer NOT NULL DEFAULT 0,
  bonus_steps integer NOT NULL DEFAULT 0,
  steps_spent integer NOT NULL DEFAULT 0,
  claimed_ig_bonus boolean DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Enable RLS on Profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Profiles Policies
CREATE POLICY "Public profiles are viewable by everyone" ON public.profiles
  FOR SELECT USING (true);

CREATE POLICY "Users can insert their own profile" ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = id);

CREATE POLICY "Users can update their own profile" ON public.profiles
  FOR UPDATE USING (auth.uid() = id);

-- Create Votes Table
CREATE TABLE public.votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voter_id uuid REFERENCES auth.users ON DELETE SET NULL,
  winner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  loser_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  voter_state text,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Enable RLS on Votes
ALTER TABLE public.votes ENABLE ROW LEVEL SECURITY;

-- Votes Policies
CREATE POLICY "Users can view their own votes" ON public.votes
  FOR SELECT USING (auth.uid() = voter_id);

CREATE POLICY "Authenticated users can insert votes" ON public.votes
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

-- Create Blocks Table
CREATE TABLE public.blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id uuid REFERENCES auth.users ON DELETE CASCADE,
  blocked_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (blocker_id, blocked_id)
);

-- Enable RLS on Blocks
ALTER TABLE public.blocks ENABLE ROW LEVEL SECURITY;

-- Blocks Policies
CREATE POLICY "Users can view their own blocks" ON public.blocks
  FOR SELECT USING (auth.uid() = blocker_id);

CREATE POLICY "Users can insert their own blocks" ON public.blocks
  FOR INSERT WITH CHECK (auth.uid() = blocker_id);

CREATE POLICY "Users can delete their own blocks" ON public.blocks
  FOR DELETE USING (auth.uid() = blocker_id);

-- Create Leaderboard Snapshot Table for caching
CREATE TABLE public.leaderboard_snapshot (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  email text,
  first_name text,
  gender text,
  avatar_url text,
  state text,
  latitude double precision,
  longitude double precision,
  elo double precision NOT NULL,
  global_rank integer NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Enable RLS on Leaderboard Snapshot
ALTER TABLE public.leaderboard_snapshot ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view the leaderboard snapshot" ON public.leaderboard_snapshot
  FOR SELECT USING (true);

-- Create Leaderboard Status Table
CREATE TABLE public.leaderboard_status (
  id integer PRIMARY KEY CHECK (id = 1),
  last_updated timestamp with time zone NOT NULL
);

-- Enable RLS on Leaderboard Status
ALTER TABLE public.leaderboard_status ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view leaderboard status" ON public.leaderboard_status
  FOR SELECT USING (true);


-- --- Helper Functions & RPCs ---

-- 1. Geolocation distance calculator (Haversine formula in miles)
CREATE OR REPLACE FUNCTION public.calculate_distance(
  lat1 double precision, 
  lon1 double precision, 
  lat2 double precision, 
  lon2 double precision
) RETURNS double precision LANGUAGE sql IMMUTABLE SET search_path = public, pg_catalog AS $$
  -- 3959 is the Earth's radius in miles.
  -- Safe acos to handle floating point precision boundaries:
  SELECT 3959.0 * acos(
    least(1.0, greatest(-1.0, 
      cos(radians(lat1)) * cos(radians(lat2)) * cos(radians(lon2) - radians(lon1)) + 
      sin(radians(lat1)) * sin(radians(lat2))
    ))
  );
$$;

-- 2. Automatic Profile creation on Auth signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.profiles (id, email, elo, votes_cast)
  VALUES (
    new.id, 
    new.email, 
    1200.0, 
    0
  );

  -- Welcome notification
  INSERT INTO public.notifications (user_id, title, message, type)
  VALUES (
    new.id,
    'Welcome to Climb! 🧗',
    'Step up, upload a photo, and make your way to the top. Happy climbing!',
    'welcome'
  );

  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();


-- 3. Get two random profiles for comparison (filtered by gender preference, excludes recently seen, excludes blocked users)
CREATE OR REPLACE FUNCTION public.get_matchup(voter_id uuid, pref text DEFAULT 'everyone')
RETURNS TABLE (
  id uuid,
  avatar_url text,
  elo double precision,
  first_name text,
  instagram_handle text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF pref = 'everyone' THEN
    RETURN QUERY
    SELECT p.id, p.avatar_url, COALESCE(p.elo, 1200.0), p.first_name, p.instagram_handle
    FROM public.profiles p
    WHERE p.id != voter_id 
      AND p.avatar_url IS NOT NULL 
      AND p.avatar_url != ''
      AND p.elo IS NOT NULL
      AND p.id NOT IN (
        SELECT v.winner_id FROM public.votes v WHERE v.voter_id = get_matchup.voter_id AND v.created_at > now() - interval '15 minutes'
        UNION
        SELECT v.loser_id FROM public.votes v WHERE v.voter_id = get_matchup.voter_id AND v.created_at > now() - interval '15 minutes'
      )
      AND p.id NOT IN (
        SELECT blocked_id FROM public.blocks WHERE blocker_id = get_matchup.voter_id AND blocked_id IS NOT NULL
        UNION
        SELECT blocker_id FROM public.blocks WHERE blocked_id = get_matchup.voter_id AND blocker_id IS NOT NULL
      )
    ORDER BY random()
    LIMIT 2;
  ELSE
    RETURN QUERY
    SELECT p.id, p.avatar_url, COALESCE(p.elo, 1200.0), p.first_name, p.instagram_handle
    FROM public.profiles p
    WHERE p.id != voter_id 
      AND p.avatar_url IS NOT NULL 
      AND p.avatar_url != ''
      AND p.elo IS NOT NULL
      AND p.gender = pref
      AND p.id NOT IN (
        SELECT v.winner_id FROM public.votes v WHERE v.voter_id = get_matchup.voter_id AND v.created_at > now() - interval '15 minutes'
        UNION
        SELECT v.loser_id FROM public.votes v WHERE v.voter_id = get_matchup.voter_id AND v.created_at > now() - interval '15 minutes'
      )
      AND p.id NOT IN (
        SELECT blocked_id FROM public.blocks WHERE blocker_id = get_matchup.voter_id AND blocked_id IS NOT NULL
        UNION
        SELECT blocker_id FROM public.blocks WHERE blocked_id = get_matchup.voter_id AND blocker_id IS NOT NULL
      )
    ORDER BY random()
    LIMIT 2;
  END IF;
END;
$$;

-- Get matchup filtered by region
CREATE OR REPLACE FUNCTION public.get_matchup_region(voter_id uuid, pref text DEFAULT 'everyone', filter_state text DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  avatar_url text,
  elo double precision,
  first_name text,
  instagram_handle text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF pref = 'everyone' THEN
    RETURN QUERY
    SELECT p.id, p.avatar_url, p.elo, p.first_name, p.instagram_handle
    FROM public.profiles p
    WHERE p.id != voter_id AND p.avatar_url IS NOT NULL
      AND (filter_state IS NULL OR p.state = filter_state)
      AND p.id NOT IN (
        SELECT v.winner_id FROM public.votes v WHERE v.voter_id = get_matchup_region.voter_id AND v.created_at > now() - interval '15 minutes'
        UNION
        SELECT v.loser_id FROM public.votes v WHERE v.voter_id = get_matchup_region.voter_id AND v.created_at > now() - interval '15 minutes'
      )
      AND p.id NOT IN (
        SELECT blocked_id FROM public.blocks WHERE blocker_id = get_matchup_region.voter_id
        UNION
        SELECT blocker_id FROM public.blocks WHERE blocked_id = get_matchup_region.voter_id
      )
    ORDER BY random()
    LIMIT 2;
  ELSE
    RETURN QUERY
    SELECT p.id, p.avatar_url, p.elo, p.first_name, p.instagram_handle
    FROM public.profiles p
    WHERE p.id != voter_id AND p.avatar_url IS NOT NULL AND p.gender = pref
      AND (filter_state IS NULL OR p.state = filter_state)
      AND p.id NOT IN (
        SELECT v.winner_id FROM public.votes v WHERE v.voter_id = get_matchup_region.voter_id AND v.created_at > now() - interval '15 minutes'
        UNION
        SELECT v.loser_id FROM public.votes v WHERE v.voter_id = get_matchup_region.voter_id AND v.created_at > now() - interval '15 minutes'
      )
      AND p.id NOT IN (
        SELECT blocked_id FROM public.blocks WHERE blocker_id = get_matchup_region.voter_id
        UNION
        SELECT blocker_id FROM public.blocks WHERE blocked_id = get_matchup_region.voter_id
      )
    ORDER BY random()
    LIMIT 2;
  END IF;
END;
$$;


-- 4. Cast a vote and update Chess ELO rating
CREATE OR REPLACE FUNCTION public.cast_vote(winner_id uuid, loser_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  voter_id uuid;
  v_voter_state text;
  r_w double precision;
  r_l double precision;
  e_w double precision;
  e_l double precision;
  k constant integer := 32;
BEGIN
  voter_id := auth.uid();
  
  -- Prevent self-voting
  IF winner_id = loser_id THEN
    RETURN;
  END IF;

  -- Ensure voter exists in auth.users before inserting FK; fallback to NULL if absent
  IF voter_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = voter_id) THEN
    voter_id := NULL;
  END IF;

  IF voter_id IS NOT NULL THEN
    SELECT state INTO v_voter_state FROM public.profiles WHERE id = voter_id;
  END IF;

  -- Check if both profiles exist; if one was deleted, advance gracefully without crashing
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = winner_id) OR
     NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = loser_id) THEN
    IF voter_id IS NOT NULL THEN
      UPDATE public.profiles SET votes_cast = votes_cast + 1 WHERE id = voter_id;
    END IF;
    RETURN;
  END IF;

  -- Get current ELO ratings (coalesce NULL to 1200.0 so missing elo never crashes)
  SELECT COALESCE(elo, 1200.0) INTO r_w FROM public.profiles WHERE id = winner_id;
  SELECT COALESCE(elo, 1200.0) INTO r_l FROM public.profiles WHERE id = loser_id;
  
  -- Expected outcomes
  e_w := 1.0 / (1.0 + power(10.0, (r_l - r_w) / 400.0));
  e_l := 1.0 / (1.0 + power(10.0, (r_w - r_l) / 400.0));
  
  -- Update ELOs in profiles
  UPDATE public.profiles SET elo = COALESCE(elo, 1200.0) + k * (1.0 - e_w) WHERE id = winner_id;
  UPDATE public.profiles SET elo = COALESCE(elo, 1200.0) + k * (0.0 - e_l) WHERE id = loser_id;
  
  -- Insert vote log (including voter_state snapshot for regional voting insights)
  BEGIN
    INSERT INTO public.votes (voter_id, winner_id, loser_id, voter_state)
    VALUES (voter_id, winner_id, loser_id, v_voter_state);
  EXCEPTION WHEN OTHERS THEN
    -- If duplicate or FK edge case, do not fail transaction
    NULL;
  END;
  
  -- Increment voter's vote count if logged in
  IF voter_id IS NOT NULL THEN
    UPDATE public.profiles SET votes_cast = votes_cast + 1 WHERE id = voter_id;
  END IF;
END;
$$;


-- 5. Retrieve paginated leaderboards (Live query, limited to top 99)
CREATE OR REPLACE FUNCTION public.get_leaderboard_data(
  viewer_id uuid,
  viewer_lat double precision,
  viewer_lon double precision,
  viewer_state text,
  lb_type text,
  gender_filter text DEFAULT 'everyone'
)
RETURNS TABLE (
  user_id uuid,
  avatar_url text,
  state text,
  elo double precision,
  global_rank integer,
  relative_rank integer,
  first_name text,
  instagram_handle text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF lb_type = 'global' THEN
    RETURN QUERY
    WITH RankedProfiles AS (
      SELECT 
        p.id, p.avatar_url, p.state, p.elo, p.first_name, p.instagram_handle,
        row_number() OVER (ORDER BY p.elo DESC)::integer as g_rank
      FROM public.profiles p
      WHERE p.avatar_url IS NOT NULL
        AND (gender_filter = 'everyone' OR p.gender = gender_filter)
    )
    SELECT 
      rp.id as user_id, rp.avatar_url, rp.state, rp.elo,
      rp.g_rank as global_rank,
      rp.g_rank as relative_rank,
      rp.first_name,
      rp.instagram_handle
    FROM RankedProfiles rp
    ORDER BY rp.g_rank ASC
    LIMIT 99;
    
  ELSIF lb_type = 'state' THEN
    RETURN QUERY
    WITH RankedProfiles AS (
      SELECT 
        p.id, p.avatar_url, p.state, p.elo, p.first_name, p.instagram_handle,
        row_number() OVER (ORDER BY p.elo DESC)::integer as g_rank
      FROM public.profiles p
      WHERE p.avatar_url IS NOT NULL
        AND (gender_filter = 'everyone' OR p.gender = gender_filter)
    )
    SELECT 
      rp.id as user_id, rp.avatar_url, rp.state, rp.elo,
      rp.g_rank as global_rank,
      row_number() OVER (ORDER BY rp.g_rank ASC)::integer as relative_rank,
      rp.first_name,
      rp.instagram_handle
    FROM RankedProfiles rp
    WHERE rp.state = viewer_state
    ORDER BY rp.g_rank ASC
    LIMIT 99;
  END IF;
END;
$$;


-- 6. Get user specific rankings across categories (Live query)
CREATE OR REPLACE FUNCTION public.get_user_ranks(
  user_id_param uuid,
  viewer_lat double precision,
  viewer_lon double precision,
  viewer_state text
)
RETURNS TABLE (
  global_rank integer,
  state_rank integer,
  neighborhood_rank integer,
  total_global integer,
  total_state integer,
  total_neighborhood integer
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN QUERY
  WITH RankedProfiles AS (
    SELECT 
      p.id, p.state,
      row_number() OVER (ORDER BY p.elo DESC)::integer as g_rank
    FROM public.profiles p
    WHERE p.avatar_url IS NOT NULL
  ),
  global_stats AS (
    SELECT 
      rp.g_rank,
      (SELECT count(*)::integer FROM RankedProfiles) as g_total
    FROM RankedProfiles rp
    WHERE rp.id = user_id_param
  ),
  state_stats AS (
    SELECT 
      s.sub_rank::integer as s_rank,
      s.sub_total::integer as s_total
    FROM (
      SELECT 
        rp2.id,
        row_number() OVER (ORDER BY rp2.g_rank ASC) as sub_rank,
        count(*) OVER () as sub_total
      FROM RankedProfiles rp2
      WHERE rp2.state = viewer_state
    ) s
    WHERE s.id = user_id_param
  )
  SELECT 
    coalesce((SELECT g_rank FROM global_stats), 0),
    coalesce((SELECT s_rank FROM state_stats), 0),
    0,
    coalesce((SELECT g_total FROM global_stats), 0),
    coalesce((SELECT s_total FROM state_stats), 0),
    0;
END;
$$;



-- =============================================
-- Clubs Feature
-- =============================================

-- Clubs Table
CREATE TABLE public.clubs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  code text NOT NULL UNIQUE DEFAULT upper(substr(md5(random()::text), 1, 6)),
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.clubs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view clubs" ON public.clubs
  FOR SELECT USING (true);

CREATE POLICY "Authenticated users can create clubs" ON public.clubs
  FOR INSERT WITH CHECK (auth.uid() = created_by);

CREATE POLICY "Creators can update their club" ON public.clubs
  FOR UPDATE USING (auth.uid() = created_by);

CREATE POLICY "Creators can delete their club" ON public.clubs
  FOR DELETE USING (auth.uid() = created_by);

-- Club Members Table
CREATE TABLE public.club_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  joined_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE(club_id, user_id)
);

ALTER TABLE public.club_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view club members" ON public.club_members
  FOR SELECT USING (true);

CREATE POLICY "Users can insert themselves" ON public.club_members
  FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete themselves or creator can delete" ON public.club_members
  FOR DELETE USING (
    auth.uid() = user_id
    OR auth.uid() IN (SELECT c.created_by FROM public.clubs c WHERE c.id = club_id)
  );

-- Create a club (max 1 per user)
CREATE OR REPLACE FUNCTION public.create_club(club_name text)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_club public.clubs;
  caller_id uuid := auth.uid();
BEGIN
  -- Check if user already created a club
  IF EXISTS (SELECT 1 FROM public.clubs WHERE created_by = caller_id) THEN
    RAISE EXCEPTION 'You have already created a club';
  END IF;

  -- Check if user is already in a club
  IF EXISTS (SELECT 1 FROM public.club_members WHERE user_id = caller_id) THEN
    RAISE EXCEPTION 'You must leave your current club before creating a new one';
  END IF;

  -- Create the club
  INSERT INTO public.clubs (name, created_by)
  VALUES (club_name, caller_id)
  RETURNING * INTO new_club;

  -- Add creator as a member
  INSERT INTO public.club_members (club_id, user_id)
  VALUES (new_club.id, caller_id);

  RETURN json_build_object(
    'id', new_club.id,
    'name', new_club.name,
    'code', new_club.code,
    'created_by', new_club.created_by
  );
END;
$$;

-- Join a club by invite code
CREATE OR REPLACE FUNCTION public.join_club(invite_code text)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  target_club public.clubs;
  caller_id uuid := auth.uid();
BEGIN
  -- Check if user is already in a club
  IF EXISTS (SELECT 1 FROM public.club_members WHERE user_id = caller_id) THEN
    RAISE EXCEPTION 'You must leave your current club before joining another';
  END IF;

  -- Find the club
  SELECT * INTO target_club FROM public.clubs WHERE upper(code) = upper(invite_code);
  IF target_club.id IS NULL THEN
    RAISE EXCEPTION 'No club code found';
  END IF;

  -- Join the club
  INSERT INTO public.club_members (club_id, user_id)
  VALUES (target_club.id, caller_id);

  RETURN json_build_object(
    'id', target_club.id,
    'name', target_club.name,
    'code', target_club.code
  );
END;
$$;

-- Allow clubs without a creator (for official school clubs)
ALTER TABLE public.clubs ALTER COLUMN created_by DROP NOT NULL;

-- Join a school club (creates the club with no creator if it doesn't exist yet)
CREATE OR REPLACE FUNCTION public.join_school_club(school_name text, school_code text)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  target_club public.clubs;
  caller_id uuid := auth.uid();
BEGIN
  -- Leave any current club first
  DELETE FROM public.club_members WHERE user_id = caller_id;

  -- Find existing school club by code
  SELECT * INTO target_club FROM public.clubs WHERE upper(code) = upper(school_code);

  -- If not found, create the school club (with no creator)
  IF target_club.id IS NULL THEN
    INSERT INTO public.clubs (name, code, created_by)
    VALUES (school_name, upper(school_code), NULL)
    RETURNING * INTO target_club;
  END IF;

  -- Join the club
  INSERT INTO public.club_members (club_id, user_id)
  VALUES (target_club.id, caller_id)
  ON CONFLICT (club_id, user_id) DO NOTHING;

  RETURN json_build_object(
    'id', target_club.id,
    'name', target_club.name,
    'code', target_club.code,
    'created_by', target_club.created_by
  );
END;
$$;

-- Leave a club (if creator, deletes the club entirely)
CREATE OR REPLACE FUNCTION public.leave_club()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_id uuid := auth.uid();
  member_club_id uuid;
  is_creator boolean;
BEGIN
  -- Find user's club
  SELECT cm.club_id INTO member_club_id
  FROM public.club_members cm WHERE cm.user_id = caller_id;

  IF member_club_id IS NULL THEN
    RAISE EXCEPTION 'You are not in a club';
  END IF;

  -- Check if user is the creator
  SELECT EXISTS (
    SELECT 1 FROM public.clubs WHERE id = member_club_id AND created_by = caller_id
  ) INTO is_creator;

  IF is_creator THEN
    -- Delete the club (cascade deletes all members)
    DELETE FROM public.clubs WHERE id = member_club_id;
  ELSE
    -- Just remove the member
    DELETE FROM public.club_members WHERE club_id = member_club_id AND user_id = caller_id;
  END IF;
END;
$$;

-- Remove a member from a club (creator only)
CREATE OR REPLACE FUNCTION public.remove_club_member(target_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_id uuid := auth.uid();
  caller_club_id uuid;
BEGIN
  -- Verify caller is a club creator
  SELECT id INTO caller_club_id FROM public.clubs WHERE created_by = caller_id;
  IF caller_club_id IS NULL THEN
    RAISE EXCEPTION 'You are not the creator of any club';
  END IF;

  -- Cannot remove yourself (use leave_club instead)
  IF target_user_id = caller_id THEN
    RAISE EXCEPTION 'Use leave_club to leave your own club';
  END IF;

  -- Remove the member
  DELETE FROM public.club_members
  WHERE club_id = caller_club_id AND user_id = target_user_id;
END;
$$;

-- Update club name (creator only)
CREATE OR REPLACE FUNCTION public.update_club_name(new_name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  UPDATE public.clubs SET name = new_name WHERE created_by = caller_id;
END;
$$;

-- Get user's club info + members
CREATE OR REPLACE FUNCTION public.get_my_club()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_id uuid := auth.uid();
  member_club_id uuid;
  club_data json;
  members_data json;
BEGIN
  -- Find user's club
  SELECT cm.club_id INTO member_club_id
  FROM public.club_members cm WHERE cm.user_id = caller_id;

  IF member_club_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Get club info
  SELECT json_build_object(
    'id', c.id,
    'name', c.name,
    'code', c.code,
    'created_by', c.created_by,
    'created_at', c.created_at
  ) INTO club_data FROM public.clubs c WHERE c.id = member_club_id;

  -- Get members with profile info
  SELECT json_agg(
    json_build_object(
      'user_id', p.id,
      'first_name', p.first_name,
      'avatar_url', p.avatar_url,
      'elo', p.elo,
      'state', p.state,
      'joined_at', cm.joined_at
    ) ORDER BY p.elo DESC
  ) INTO members_data
  FROM public.club_members cm
  JOIN public.profiles p ON p.id = cm.user_id
  WHERE cm.club_id = member_club_id;

  RETURN json_build_object(
    'club', club_data,
    'members', COALESCE(members_data, '[]'::json)
  );
END;
$$;

-- Club leaderboard (returns members ranked by ELO, for Summit tab, limited to top 99)
CREATE OR REPLACE FUNCTION public.get_club_leaderboard(
  target_club_id uuid,
  gender_filter text DEFAULT 'everyone'
)
RETURNS TABLE (
  user_id uuid,
  first_name text,
  avatar_url text,
  state text,
  elo double precision,
  relative_rank bigint,
  instagram_handle text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id AS user_id,
    p.first_name,
    p.avatar_url,
    p.state,
    p.elo,
    ROW_NUMBER() OVER (ORDER BY p.elo DESC) AS relative_rank,
    p.instagram_handle
  FROM public.club_members cm
  JOIN public.profiles p ON p.id = cm.user_id
  WHERE cm.club_id = target_club_id
    AND (gender_filter = 'everyone' OR p.gender = gender_filter)
  ORDER BY p.elo DESC
  LIMIT 99;
END;
$$;

-- Get matchup filtered to club members only
CREATE OR REPLACE FUNCTION public.get_matchup_club(voter_id uuid, pref text DEFAULT 'everyone', filter_club_id uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  avatar_url text,
  elo double precision,
  first_name text,
  instagram_handle text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF pref = 'everyone' THEN
    RETURN QUERY
    SELECT p.id, p.avatar_url, p.elo, p.first_name, p.instagram_handle
    FROM public.profiles p
    JOIN public.club_members cm ON cm.user_id = p.id AND cm.club_id = filter_club_id
    WHERE p.id != voter_id AND p.avatar_url IS NOT NULL
      AND p.id NOT IN (
        SELECT v.winner_id FROM public.votes v WHERE v.voter_id = get_matchup_club.voter_id AND v.created_at > now() - interval '15 minutes'
        UNION
        SELECT v.loser_id FROM public.votes v WHERE v.voter_id = get_matchup_club.voter_id AND v.created_at > now() - interval '15 minutes'
      )
      AND p.id NOT IN (
        SELECT blocked_id FROM public.blocks WHERE blocker_id = get_matchup_club.voter_id
        UNION
        SELECT blocker_id FROM public.blocks WHERE blocked_id = get_matchup_club.voter_id
      )
    ORDER BY random()
    LIMIT 2;
  ELSE
    RETURN QUERY
    SELECT p.id, p.avatar_url, p.elo, p.first_name, p.instagram_handle
    FROM public.profiles p
    JOIN public.club_members cm ON cm.user_id = p.id AND cm.club_id = filter_club_id
    WHERE p.id != voter_id AND p.avatar_url IS NOT NULL AND p.gender = pref
      AND p.id NOT IN (
        SELECT v.winner_id FROM public.votes v WHERE v.voter_id = get_matchup_club.voter_id AND v.created_at > now() - interval '15 minutes'
        UNION
        SELECT v.loser_id FROM public.votes v WHERE v.voter_id = get_matchup_club.voter_id AND v.created_at > now() - interval '15 minutes'
      )
      AND p.id NOT IN (
        SELECT blocked_id FROM public.blocks WHERE blocker_id = get_matchup_club.voter_id
        UNION
        SELECT blocker_id FROM public.blocks WHERE blocked_id = get_matchup_club.voter_id
      )
    ORDER BY random()
    LIMIT 2;
  END IF;
END;
$$;


-- =============================================
-- Revoke execution from PUBLIC and grant to authenticated
-- =============================================

-- Revoke default public execution privileges
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.refresh_leaderboard_if_needed() FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public.get_matchup(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.cast_vote(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_leaderboard_data(uuid, double precision, double precision, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_user_ranks(uuid, double precision, double precision, text) FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public.create_club(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.join_club(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.leave_club() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.remove_club_member(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.update_club_name(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_my_club() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_club_leaderboard(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_matchup_club(uuid, text, uuid) FROM PUBLIC;

-- Grant execution to authenticated & service_role
GRANT EXECUTE ON FUNCTION public.get_matchup(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_matchup(uuid, text) TO service_role;

GRANT EXECUTE ON FUNCTION public.cast_vote(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cast_vote(uuid, uuid) TO service_role;

GRANT EXECUTE ON FUNCTION public.get_leaderboard_data(uuid, double precision, double precision, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_leaderboard_data(uuid, double precision, double precision, text, text) TO service_role;

GRANT EXECUTE ON FUNCTION public.get_user_ranks(uuid, double precision, double precision, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_ranks(uuid, double precision, double precision, text) TO service_role;

GRANT EXECUTE ON FUNCTION public.create_club(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_club(text) TO service_role;

GRANT EXECUTE ON FUNCTION public.join_club(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_club(text) TO service_role;

GRANT EXECUTE ON FUNCTION public.leave_club() TO authenticated;
GRANT EXECUTE ON FUNCTION public.leave_club() TO service_role;

GRANT EXECUTE ON FUNCTION public.remove_club_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_club_member(uuid) TO service_role;

GRANT EXECUTE ON FUNCTION public.update_club_name(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_club_name(text) TO service_role;

GRANT EXECUTE ON FUNCTION public.get_my_club() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_club() TO service_role;

GRANT EXECUTE ON FUNCTION public.get_club_leaderboard(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_club_leaderboard(uuid) TO service_role;

GRANT EXECUTE ON FUNCTION public.get_matchup_club(uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_matchup_club(uuid, text, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.join_school_club(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.join_school_club(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_school_club(text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_matchup_region(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_matchup_region(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_matchup_region(uuid, text, text) TO service_role;

-- Secure Instagram Unlock RPC (enforces 25 steps strictly on the server)
CREATE OR REPLACE FUNCTION public.unlock_user_instagram(target_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_voter_id uuid := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_avail integer;
  v_target_handle text;
  v_unlocked text[];
BEGIN
  IF v_voter_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF target_user_id = v_voter_id THEN
    RAISE EXCEPTION 'Cannot unlock own profile';
  END IF;

  -- Lock caller profile row
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = v_voter_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  -- Get target user's Instagram handle
  SELECT instagram_handle INTO v_target_handle
  FROM public.profiles
  WHERE id = target_user_id;

  IF v_target_handle IS NULL OR trim(v_target_handle) = '' THEN
    RAISE EXCEPTION 'This user has not attached an Instagram handle';
  END IF;

  v_unlocked := COALESCE(v_profile.unlocked_instagrams, ARRAY[]::text[]);

  -- If already unlocked, return handle without charging
  IF target_user_id::text = ANY(v_unlocked) THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_unlocked', true,
      'instagram_handle', v_target_handle,
      'steps_spent', v_profile.steps_spent
    );
  END IF;

  -- Calculate true available steps on the server
  v_avail := (
    COALESCE(v_profile.votes_cast, 0)
    + CASE WHEN COALESCE(v_profile.claimed_ig_bonus, false) THEN 50 ELSE 0 END
    + COALESCE(v_profile.bonus_steps, 0)
    - COALESCE(v_profile.steps_spent, 0)
  );

  IF v_avail < 25 THEN
    RAISE EXCEPTION 'Insufficient steps. 25 steps required, you have %', v_avail;
  END IF;

  -- Deduct 25 steps and add target user to unlocked_instagrams
  UPDATE public.profiles
  SET 
    steps_spent = COALESCE(steps_spent, 0) + 25,
    unlocked_instagrams = array_append(v_unlocked, target_user_id::text)
  WHERE id = v_voter_id;

  RETURN jsonb_build_object(
    'success', true,
    'already_unlocked', false,
    'instagram_handle', v_target_handle,
    'steps_spent', COALESCE(v_profile.steps_spent, 0) + 25
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.unlock_user_instagram(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.unlock_user_instagram(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unlock_user_instagram(uuid) TO service_role;



-- delete_own_account function to allow users to delete their own account
CREATE OR REPLACE FUNCTION public.delete_own_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_id uuid;
BEGIN
  caller_id := auth.uid();
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  DELETE FROM auth.users WHERE id = caller_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_own_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_own_account() TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_own_account() TO service_role;


-- =========================================================================
-- IN-APP NOTIFICATIONS SYSTEM
-- =========================================================================

-- Create Notifications Table
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL,
  message text NOT NULL,
  type text NOT NULL, -- 'grade_up', 'club_join', etc.
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Enable RLS on Notifications
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- Notifications RLS Policies
CREATE POLICY "Users can view their own notifications" ON public.notifications
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can update their own notifications (mark as read)" ON public.notifications
  FOR UPDATE USING (auth.uid() = user_id);

CREATE POLICY "System can insert notifications" ON public.notifications
  FOR INSERT WITH CHECK (true);

-- ELO to Grade Converter Helper for triggers
CREATE OR REPLACE FUNCTION public.get_elo_grade(elo double precision)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF elo IS NULL THEN RETURN 'F'; END IF;
  IF elo >= 1600 THEN RETURN 'A+'; END IF;
  IF elo >= 1500 THEN RETURN 'A'; END IF;
  IF elo >= 1400 THEN RETURN 'A-'; END IF;
  IF elo >= 1300 THEN RETURN 'B+'; END IF;
  IF elo >= 1200 THEN RETURN 'B'; END IF;
  IF elo >= 1100 THEN RETURN 'B-'; END IF;
  IF elo >= 1000 THEN RETURN 'C+'; END IF;
  IF elo >= 900 THEN RETURN 'C'; END IF;
  IF elo >= 800 THEN RETURN 'C-'; END IF;
  IF elo >= 700 THEN RETURN 'D'; END IF;
  RETURN 'F';
END;
$$;

-- Trigger to notify on grade promotion
CREATE OR REPLACE FUNCTION public.on_profile_elo_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  old_grade text;
  new_grade text;
BEGIN
  BEGIN
    old_grade := public.get_elo_grade(OLD.elo);
    new_grade := public.get_elo_grade(NEW.elo);
    
    IF old_grade <> new_grade THEN
      DECLARE
        old_rank int;
        new_rank int;
        grade_ranks text[] := ARRAY['F', 'D', 'C-', 'C', 'C+', 'B-', 'B', 'B+', 'A-', 'A', 'A+'];
      BEGIN
        old_rank := array_position(grade_ranks, old_grade);
        new_rank := array_position(grade_ranks, new_grade);
        
        IF new_rank > old_rank THEN
          INSERT INTO public.notifications (user_id, title, message, type)
          VALUES (
            NEW.id,
            'Grade Promoted! 📈',
            'Congratulations! You just climbed to a new grade: ' || new_grade || '! Keep it up!',
            'grade_up'
          );
        END IF;
      END;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Notification issues should NEVER abort profile or voting operations
    NULL;
  END;
  
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trigger_profile_elo_update
  AFTER UPDATE OF elo ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.on_profile_elo_update();

-- Trigger to notify on new club member joins
CREATE OR REPLACE FUNCTION public.on_club_member_join()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  joining_user_name text;
  joined_club_name text;
  club_creator_id uuid;
  member_record record;
BEGIN
  -- Get the joining user's name
  SELECT COALESCE(first_name, 'A new climber') INTO joining_user_name
  FROM public.profiles WHERE id = NEW.user_id;
  
  -- Get the club name and creator
  SELECT name, created_by INTO joined_club_name, club_creator_id
  FROM public.clubs WHERE id = NEW.club_id;
  
  -- 1. Notify the club creator (if they are not the joining user)
  IF club_creator_id <> NEW.user_id THEN
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (
      club_creator_id,
      'New Club Member! 👥',
      joining_user_name || ' has joined your club ' || joined_club_name || '!',
      'club_join'
    );
  END IF;
  
  -- 2. Notify all existing club members (except the joining user and creator)
  FOR member_record IN 
    SELECT user_id FROM public.club_members 
    WHERE club_id = NEW.club_id AND user_id <> NEW.user_id AND user_id <> club_creator_id
  LOOP
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (
      member_record.user_id,
      'New Club Mate! 🤝',
      joining_user_name || ' joined your club ' || joined_club_name || '!',
      'club_join'
    );
  END LOOP;
  
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trigger_club_member_join
  AFTER INSERT ON public.club_members
  FOR EACH ROW
  EXECUTE FUNCTION public.on_club_member_join();


-- Helper function to record an Instagram profile view notification
CREATE OR REPLACE FUNCTION public.notify_profile_star_view(target_user_id uuid, viewer_name text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  -- Do not notify self
  IF auth.uid() = target_user_id THEN
    RETURN;
  END IF;

  INSERT INTO public.notifications (user_id, title, message, type)
  VALUES (
    target_user_id,
    'Instagram Profile View!',
    COALESCE(NULLIF(viewer_name, ''), 'Someone') || ' checked out your Instagram profile!',
    'ig_view'
  );
END;
$$;

-- Get aggregated regional vote statistics for the authenticated user
-- Shows which regions vote the user most highly and least highly
CREATE OR REPLACE FUNCTION public.get_regional_vote_stats()
RETURNS TABLE (
  region text,
  wins bigint,
  losses bigint,
  total_votes bigint,
  win_rate double precision
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH UserVotes AS (
    SELECT
      COALESCE(NULLIF(trim(v.voter_state), ''), NULLIF(trim(p.state), '')) AS voter_region,
      (v.winner_id = v_uid) AS is_win
    FROM public.votes v
    LEFT JOIN public.profiles p ON p.id = v.voter_id
    WHERE v.winner_id = v_uid OR v.loser_id = v_uid
  )
  SELECT
    uv.voter_region AS region,
    COUNT(*) FILTER (WHERE uv.is_win)::bigint AS wins,
    COUNT(*) FILTER (WHERE NOT uv.is_win)::bigint AS losses,
    COUNT(*)::bigint AS total_votes,
    ROUND((COUNT(*) FILTER (WHERE uv.is_win)::numeric / COUNT(*)::numeric) * 100.0, 1)::double precision AS win_rate
  FROM UserVotes uv
  WHERE uv.voter_region IS NOT NULL
    AND uv.voter_region <> ''
    AND uv.voter_region <> 'Unknown'
    AND uv.voter_region <> 'Unknown State'
  GROUP BY uv.voter_region
  ORDER BY win_rate DESC, wins DESC, total_votes DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_regional_vote_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_regional_vote_stats() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_regional_vote_stats() TO service_role;

-- ========================================================
-- High-Performance Indexes for Rapid Loading & Querying
-- ========================================================
CREATE INDEX IF NOT EXISTS idx_votes_voter_created ON public.votes (voter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_votes_winner_loser ON public.votes (winner_id, loser_id);
CREATE INDEX IF NOT EXISTS idx_votes_winner ON public.votes (winner_id);
CREATE INDEX IF NOT EXISTS idx_votes_loser ON public.votes (loser_id);
CREATE INDEX IF NOT EXISTS idx_profiles_elo ON public.profiles (elo DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_matchup ON public.profiles (gender, state) WHERE avatar_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_club_members_lookup ON public.club_members (club_id, user_id);
CREATE INDEX IF NOT EXISTS idx_club_members_user ON public.club_members (user_id);
CREATE INDEX IF NOT EXISTS idx_blocks_lookup ON public.blocks (blocker_id, blocked_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications (user_id, created_at DESC);




