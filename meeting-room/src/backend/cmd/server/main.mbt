///|
fn env_or(key : String, default_val : String) -> String {
  match @env.get_env_var(key) {
    Some(v) if v.trim().to_owned() != "" => v.trim().to_owned()
    _ => default_val
  }
}

///|
fn env_bool(key : String) -> Bool {
  match @env.get_env_var(key) {
    Some(v) => {
      let lower = v.trim().to_owned().to_lower()
      lower == "true" || lower == "1" || lower == "yes"
    }
    None => false
  }
}

///|
fn strip_trailing_slash(path : String) -> String {
  let mut p = path
  while p.length() > 1 && p[p.length() - 1] == '/' {
    p = p[:p.length() - 1].to_owned()
  }
  p
}

///|
async fn run_healthcheck(port_str : String) -> Bool {
  let url = "http://127.0.0.1:\{port_str}/api/health"
  try {
    let (resp, _) = @async.with_timeout(3_000, () => @http.get(url))
    resp.code == 200
  } catch {
    _ => false
  }
}

///|
async fn main {
  let port_str = env_or("PORT", "3000")

  // Native --healthcheck mode for minimal distroless/alpine container probes
  let args = @env.args()
  for arg in args {
    if arg == "--healthcheck" {
      let ok = run_healthcheck(port_str)
      if !ok {
        println("healthcheck failed")
        abort("healthcheck failed")
      }
      return
    }
  }

  // Keep 100% env var compatibility with 0.1.0 / 0.1.1:
  // MEETING_ROOM_DATA_DIR > DATA_DIR > /app/data
  let data_dir = strip_trailing_slash(
    env_or("MEETING_ROOM_DATA_DIR", env_or("DATA_DIR", "/app/data")),
  )
  let static_dir = env_or("STATIC_DIR", "/app/public")
  let dootask_server = strip_trailing_slash(
    env_or("DOOTASK_SERVER", "http://nginx"),
  )
  let app_id = env_or("DOOTASK_APP_ID", "meeting-room")
  let app_secret = env_or("APP_SECRET", "")
  let admin_raw = env_or("MEETING_ROOM_ADMIN_USER_IDS", "")
  let skip_seed = env_bool("MEETING_ROOM_SKIP_SEED")
  let version = env_or(
    "MEETING_ROOM_VERSION",
    @meeting_room_server.APP_VERSION,
  )
  let tz = env_or("TZ", "Asia/Shanghai")
  let dev_bypass_auth = env_bool("DEV_BYPASS_AUTH") ||
    env_or("NODE_ENV", "production") == "development"

  @fs.mkdir(data_dir, permission=0o755, recursive=true, allow_exist=true) catch {
    e => {
      println("Failed to create DATA_DIR '\{data_dir}': \{e}")
      return
    }
  }

  let db_path = env_or("MEETING_ROOM_DB_PATH", "\{data_dir}/meeting-room.db")

  let config : @meeting_room_server.AppConfig = {
    data_dir,
    db_path,
    static_dir,
    dootask_server,
    app_id,
    app_secret,
    admin_user_ids: @plugin_kit.parse_admin_ids(admin_raw),
    skip_seed,
    version,
    dev_bypass_auth,
    tz,
  }

  let app = @meeting_room_server.AppState::init(config) catch {
    e => {
      println("Failed to initialize meeting-room server: \{e.to_json().stringify()}")
      return
    }
  }
  defer app.close()

  let bind_addr = "0.0.0.0:\{port_str}"
  let addr = @socket.Addr::parse(bind_addr) catch {
    e => {
      println("Invalid bind address '\{bind_addr}': \{e}")
      return
    }
  }
  let srv = @http.Server(addr, reuse_addr=true) catch {
    e => {
      println("Failed to listen on '\{bind_addr}': \{e}")
      return
    }
  }
  defer srv.close()

  println(
    "DooTask Meeting Rooms MoonBit Native server v\{version} listening on \{bind_addr} (db=\{db_path}, static=\{static_dir})",
  )

  app.serve(srv)
}
