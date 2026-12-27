package migrate

// LegacyProcdef maps old MySQL <prefix>approve_procdef rows.
type LegacyProcdef struct {
	ID          int64
	Name        string
	Version     int64
	Resource    string
	UserID      string
	UserName    string
	Company     string
	DeployTime  string
	CreatedTime string
}

// LegacyProcInst maps old MySQL <prefix>approve_proc_inst / _history rows.
type LegacyProcInst struct {
	ID            int64
	ProcDefID     int64
	ProcDefName   string
	Title         string
	DepartmentID  int64
	Department    string
	Company       string
	NodeID        string
	Candidate     string
	TaskID        int64
	StartTime     string
	EndTime       string
	Duration      int64
	StartUserID   string
	StartUserName string
	IsFinished    bool
	Var           string
	State         int
	LatestComment string
	GlobalComment string
}

// LegacyExecution maps old MySQL <prefix>approve_execution / _history rows.
type LegacyExecution struct {
	ID         int64
	ProcInstID int64
	ProcDefID  int64
	NodeInfos  string
	IsActive   int
	StartTime  string
}

// LegacyTask maps old MySQL <prefix>approve_task / _history rows.
type LegacyTask struct {
	ID            int64
	NodeID        string
	Step          int
	ProcInstID    int64
	Assignee      string
	CreateTime    string
	ClaimTime     string
	MemberCount   int
	UnCompleteNum int
	AgreeNum      int
	ActType       string
	IsFinished    bool
}

// LegacyIdentitylink maps old MySQL <prefix>approve_identitylink / _history rows.
type LegacyIdentitylink struct {
	ID         int64
	Group      string
	Type       string
	UserID     string
	UserName   string
	TaskID     int64
	Step       int
	ProcInstID int64
	Company    string
	Comment    string
	IsSystem   int
	State      int
}

// LegacyNodeInfo represents an element inside execution.node_infos JSON.
type LegacyNodeInfo struct {
	NodeID      string `json:"nodeId"`
	Type        string `json:"type"`
	AproverType string `json:"aproverType"`
	SetType     int    `json:"settype"`
	Approver    string `json:"approver"`
	AproverID   string `json:"aproverId"`
	MemberCount int    `json:"memberCount"`
	Level       int    `json:"level"`
	ActType     string `json:"actType"`
}

// LegacySource abstracts read-only access to the old MySQL database (injectable for tests).
type LegacySource interface {
	Procdefs() ([]LegacyProcdef, error)
	ProcInsts() ([]LegacyProcInst, error)
	ExecutionByInst(procInstID int64) (*LegacyExecution, error)
	TasksByInst(procInstID int64) ([]LegacyTask, error)
	IdentitylinksByInst(procInstID int64) ([]LegacyIdentitylink, error)
	Close() error
}
