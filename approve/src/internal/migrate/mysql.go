package migrate

import (
	"database/sql"
	"fmt"
	"time"

	"github.com/go-sql-driver/mysql"

	"dootask-approve/internal/config"
)

// MySQLConfig holds read-only legacy MySQL connection parameters.
type MySQLConfig struct {
	Host     string
	Port     int
	Database string
	User     string
	Password string
	Prefix   string
}

// ConfigFromAppConfig builds MySQLConfig from app Config, or nil if unconfigured.
func ConfigFromAppConfig(cfg config.Config) *MySQLConfig {
	if !cfg.HasLegacyMySQL() {
		return nil
	}
	return &MySQLConfig{
		Host:     cfg.DBHost,
		Port:     cfg.DBPort,
		Database: cfg.DBDatabase,
		User:     cfg.DBUsername,
		Password: cfg.DBPassword,
		Prefix:   cfg.DBPrefix + "approve_",
	}
}

type mysqlSource struct {
	db     *sql.DB
	prefix string
}

// OpenMySQLSource connects read-only to the legacy MySQL database.
func OpenMySQLSource(cfg MySQLConfig) (LegacySource, error) {
	mc := mysql.NewConfig()
	mc.User = cfg.User
	mc.Passwd = cfg.Password
	mc.Net = "tcp"
	mc.Addr = fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	mc.DBName = cfg.Database
	mc.Timeout = 10 * time.Second
	mc.ReadTimeout = 30 * time.Second
	mc.ParseTime = false

	conn, err := sql.Open("mysql", mc.FormatDSN())
	if err != nil {
		return nil, err
	}
	conn.SetMaxOpenConns(2)
	if err := conn.Ping(); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return &mysqlSource{db: conn, prefix: cfg.Prefix}, nil
}

func (s *mysqlSource) Close() error {
	return s.db.Close()
}

func (s *mysqlSource) Procdefs() ([]LegacyProcdef, error) {
	rows, err := s.db.Query(fmt.Sprintf(
		"SELECT id, COALESCE(name,''), COALESCE(version,1), COALESCE(resource,''), COALESCE(userid,''), COALESCE(username,''), COALESCE(company,''), COALESCE(deploy_time,''), COALESCE(created_time,'') FROM `%sprocdef`",
		s.prefix,
	))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]LegacyProcdef, 0)
	for rows.Next() {
		var r LegacyProcdef
		if err := rows.Scan(&r.ID, &r.Name, &r.Version, &r.Resource, &r.UserID, &r.UserName, &r.Company, &r.DeployTime, &r.CreatedTime); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *mysqlSource) queryInsts(table string) []LegacyProcInst {
	rows, err := s.db.Query(fmt.Sprintf(
		"SELECT id, COALESCE(proc_def_id,0), COALESCE(proc_def_name,''), COALESCE(title,''), COALESCE(department_id,0), COALESCE(department,''), COALESCE(company,''), COALESCE(node_id,''), COALESCE(candidate,''), COALESCE(task_id,0), COALESCE(start_time,''), COALESCE(end_time,''), COALESCE(duration,0), COALESCE(start_user_id,''), COALESCE(start_user_name,''), COALESCE(is_finished,0), COALESCE(`var`,''), COALESCE(state,0), COALESCE(latest_comment,''), COALESCE(global_comment,'') FROM `%s%s`",
		s.prefix, table,
	))
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := make([]LegacyProcInst, 0)
	for rows.Next() {
		var r LegacyProcInst
		var isFin int
		if err := rows.Scan(
			&r.ID, &r.ProcDefID, &r.ProcDefName, &r.Title, &r.DepartmentID, &r.Department,
			&r.Company, &r.NodeID, &r.Candidate, &r.TaskID, &r.StartTime, &r.EndTime,
			&r.Duration, &r.StartUserID, &r.StartUserName, &isFin, &r.Var, &r.State,
			&r.LatestComment, &r.GlobalComment,
		); err != nil {
			continue
		}
		r.IsFinished = isFin != 0
		out = append(out, r)
	}
	return out
}

func (s *mysqlSource) ProcInsts() ([]LegacyProcInst, error) {
	running := s.queryInsts("proc_inst")
	history := s.queryInsts("proc_inst_history")
	seen := make(map[int64]bool, len(running))
	out := make([]LegacyProcInst, 0, len(running)+len(history))
	for _, r := range running {
		seen[r.ID] = true
		out = append(out, r)
	}
	for _, h := range history {
		if !seen[h.ID] {
			out = append(out, h)
		}
	}
	return out, nil
}

func (s *mysqlSource) queryExecution(table string, procInstID int64) *LegacyExecution {
	var e LegacyExecution
	err := s.db.QueryRow(fmt.Sprintf(
		"SELECT id, proc_inst_id, COALESCE(proc_def_id,0), COALESCE(node_infos,''), COALESCE(is_active,0), COALESCE(start_time,'') FROM `%s%s` WHERE proc_inst_id = ? LIMIT 1",
		s.prefix, table,
	), procInstID).Scan(&e.ID, &e.ProcInstID, &e.ProcDefID, &e.NodeInfos, &e.IsActive, &e.StartTime)
	if err != nil {
		return nil
	}
	return &e
}

func (s *mysqlSource) ExecutionByInst(procInstID int64) (*LegacyExecution, error) {
	if e := s.queryExecution("execution", procInstID); e != nil {
		return e, nil
	}
	return s.queryExecution("execution_history", procInstID), nil
}

func (s *mysqlSource) queryTasks(table string, procInstID int64) []LegacyTask {
	rows, err := s.db.Query(fmt.Sprintf(
		"SELECT id, COALESCE(node_id,''), COALESCE(step,0), proc_inst_id, COALESCE(assignee,''), COALESCE(create_time,''), COALESCE(claim_time,''), COALESCE(member_count,0), COALESCE(un_complete_num,0), COALESCE(agree_num,0), COALESCE(act_type,''), COALESCE(is_finished,0) FROM `%s%s` WHERE proc_inst_id = ? ORDER BY id ASC",
		s.prefix, table,
	), procInstID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := make([]LegacyTask, 0)
	for rows.Next() {
		var t LegacyTask
		var isFin int
		if err := rows.Scan(&t.ID, &t.NodeID, &t.Step, &t.ProcInstID, &t.Assignee, &t.CreateTime, &t.ClaimTime, &t.MemberCount, &t.UnCompleteNum, &t.AgreeNum, &t.ActType, &isFin); err != nil {
			continue
		}
		t.IsFinished = isFin != 0
		out = append(out, t)
	}
	return out
}

func (s *mysqlSource) TasksByInst(procInstID int64) ([]LegacyTask, error) {
	run := s.queryTasks("task", procInstID)
	his := s.queryTasks("task_history", procInstID)
	seen := make(map[int64]bool, len(run))
	out := make([]LegacyTask, 0, len(run)+len(his))
	for _, r := range run {
		seen[r.ID] = true
		out = append(out, r)
	}
	for _, h := range his {
		if !seen[h.ID] {
			out = append(out, h)
		}
	}
	return out, nil
}

func (s *mysqlSource) queryIdentitylinks(table string, procInstID int64) []LegacyIdentitylink {
	rows, err := s.db.Query(fmt.Sprintf(
		"SELECT id, COALESCE(`group`,''), COALESCE(`type`,''), COALESCE(user_id,''), COALESCE(user_name,''), COALESCE(task_id,0), COALESCE(step,0), proc_inst_id, COALESCE(company,''), COALESCE(comment,''), COALESCE(is_system,0), COALESCE(state,0) FROM `%s%s` WHERE proc_inst_id = ? ORDER BY id ASC",
		s.prefix, table,
	), procInstID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := make([]LegacyIdentitylink, 0)
	for rows.Next() {
		var il LegacyIdentitylink
		if err := rows.Scan(&il.ID, &il.Group, &il.Type, &il.UserID, &il.UserName, &il.TaskID, &il.Step, &il.ProcInstID, &il.Company, &il.Comment, &il.IsSystem, &il.State); err != nil {
			continue
		}
		out = append(out, il)
	}
	return out
}

func (s *mysqlSource) IdentitylinksByInst(procInstID int64) ([]LegacyIdentitylink, error) {
	run := s.queryIdentitylinks("identitylink", procInstID)
	his := s.queryIdentitylinks("identitylink_history", procInstID)
	seen := make(map[int64]bool, len(run))
	out := make([]LegacyIdentitylink, 0, len(run)+len(his))
	for _, r := range run {
		seen[r.ID] = true
		out = append(out, r)
	}
	for _, h := range his {
		if !seen[h.ID] {
			out = append(out, h)
		}
	}
	return out, nil
}
