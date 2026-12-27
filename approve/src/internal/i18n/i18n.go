package i18n

import (
	"fmt"
	"net/http"
	"regexp"
)

// Locale represents a supported DooTask UI language.
type Locale string

const (
	DefaultLocale Locale = "en"
)

var supportedLocales = map[string]Locale{
	"zh":     "zh",
	"zh-CHT": "zh-CHT",
	"en":     "en",
	"ko":     "ko",
	"ja":     "ja",
	"de":     "de",
	"fr":     "fr",
	"id":     "id",
	"ru":     "ru",
}

// ResolveLocale normalizes raw lang values exactly like lib/i18n/locale.ts.
func ResolveLocale(raw string) Locale {
	if loc, ok := supportedLocales[raw]; ok {
		return loc
	}
	return DefaultLocale
}

// LocaleFromRequest extracts locale from X-Lang header, falling back to ?lang=, then en.
func LocaleFromRequest(r *http.Request) Locale {
	if r == nil {
		return DefaultLocale
	}
	if h := r.Header.Get("x-lang"); h != "" {
		return ResolveLocale(h)
	}
	if r.URL != nil {
		if q := r.URL.Query().Get("lang"); q != "" {
			return ResolveLocale(q)
		}
	}
	return DefaultLocale
}

// LocaleChain returns the fallback resolution chain for a locale.
func LocaleChain(locale Locale) []Locale {
	switch locale {
	case "zh-CHT":
		return []Locale{"zh-CHT", "zh", DefaultLocale}
	case DefaultLocale:
		return []Locale{DefaultLocale}
	default:
		return []Locale{locale, DefaultLocale}
	}
}

// Params holds interpolation values for {key} placeholders.
type Params map[string]any

// TFunc translates a message key with optional interpolation parameters.
type TFunc func(key string, params ...Params) string

// MakeT returns a TFunc bound to the given locale.
func MakeT(locale Locale) TFunc {
	return func(key string, params ...Params) string {
		var p Params
		if len(params) > 0 {
			p = params[0]
		}
		return Translate(locale, key, p)
	}
}

// ServerT returns a TFunc bound to the request's locale.
func ServerT(r *http.Request) TFunc {
	return MakeT(LocaleFromRequest(r))
}

var placeholderRE = regexp.MustCompile(`\{(\w+)\}`)

func interpolate(text string, params Params) string {
	if len(params) == 0 {
		return text
	}
	return placeholderRE.ReplaceAllStringFunc(text, func(m string) string {
		k := m[1 : len(m)-1]
		if v, ok := params[k]; ok {
			return fmt.Sprint(v)
		}
		return m
	})
}

type msgEntry struct {
	zh string
	en string
}

// Translate resolves key using locale fallback chain and interpolates placeholders.
func Translate(locale Locale, key string, params Params) string {
	entry, ok := messages[key]
	if !ok {
		return interpolate(key, params)
	}
	for _, loc := range LocaleChain(locale) {
		switch loc {
		case "zh":
			if entry.zh != "" {
				return interpolate(entry.zh, params)
			}
		case "en":
			if entry.en != "" {
				return interpolate(entry.en, params)
			}
		}
	}
	return interpolate(entry.en, params)
}

var messages = map[string]msgEntry{
	// common / categories
	"category.attendance": {zh: "假勤", en: "Attendance"},
	"category.admin":      {zh: "行政", en: "Administration"},
	"category.finance":    {zh: "财务", en: "Finance"},
	"category.hr":         {zh: "人事", en: "HR"},
	"category.other":      {zh: "其他", en: "Other"},

	// server errors
	"server.err.missingDefIdParam":      {zh: "缺少 defId", en: "Missing defId"},
	"server.err.missingDefId":           {zh: "缺少模板 id", en: "Missing template id"},
	"server.err.defNotFound":            {zh: "模板不存在", en: "Template not found"},
	"server.err.defInUse":               {zh: "该模板已有历史审批单，无法删除，请改为停用", en: "This template has existing approval records and cannot be deleted; please disable it instead"},
	"server.err.defDisabled":            {zh: "该模板已停用，无法发起", en: "This template is disabled and cannot be used"},
	"server.err.formInvalid":            {zh: "表单校验未通过", en: "Form validation failed"},
	"server.err.startFailed":            {zh: "发起失败", en: "Failed to submit request"},
	"server.err.missingInstId":          {zh: "缺少审批单 id", en: "Missing approval id"},
	"server.err.instNotFound":           {zh: "审批单不存在", en: "Approval not found"},
	"server.err.noViewPerm":             {zh: "无权查看该审批单", en: "You are not allowed to view this approval"},
	"server.err.noCommentPerm":          {zh: "无权评论该审批单", en: "You are not allowed to comment on this approval"},
	"server.err.emptyComment":           {zh: "评论内容不能为空", en: "Comment cannot be empty"},
	"server.err.adminOnlyTemplates":     {zh: "仅管理员可管理模板", en: "Only administrators can manage templates"},
	"server.err.missingDefName":         {zh: "缺少模板名称", en: "Missing template name"},
	"server.err.badBody":                {zh: "请求体无效", en: "Invalid request body"},
	"server.err.emptyDefName":           {zh: "模板名称不能为空", en: "Template name cannot be empty"},
	"server.err.categoryListRequired":   {zh: "至少保留一个模板分类", en: "At least one template category is required"},
	"server.err.categoryTooMany":        {zh: "分类数量不能超过 {max} 个", en: "Cannot exceed {max} categories"},
	"server.err.categoryInvalidCode":    {zh: "分类编码格式非法", en: "Invalid category code"},
	"server.err.categoryNameRequired":   {zh: "分类名称不能为空", en: "Category name cannot be empty"},
	"server.err.categoryNameTooLong":    {zh: "分类名称不能超过 {max} 个字符", en: "Category name cannot exceed {max} characters"},
	"server.err.categoryDuplicate":      {zh: "分类名称或编码重复", en: "Duplicate category name or code"},
	"server.err.categoryOtherRequired":  {zh: "默认兜底分类「其他」不可删除", en: `The fallback "Other" category cannot be removed`},
	"server.err.missingTaskId":          {zh: "缺少任务 id", en: "Missing task id"},
	"server.err.taskNotFound":           {zh: "任务不存在", en: "Task not found"},
	"server.err.badAction":              {zh: "非法 action", en: "Invalid action"},
	"server.err.withdrawOwnOnly":        {zh: "只能撤回本人发起的审批", en: "You can only withdraw approvals you started"},
	"server.err.notPendingApprover":     {zh: "您不是当前待审人或已处理过", en: "You are not a current approver or have already acted"},
	"server.err.actFailed":              {zh: "操作失败", en: "Operation failed"},
	"server.err.resubmitInitiatorOnly":  {zh: "仅发起人可重新提交", en: "Only the initiator can resubmit"},
	"server.err.resubmitFailed":         {zh: "重新提交失败", en: "Failed to resubmit"},
	"server.err.useMultipart":           {zh: "请用 multipart/form-data 上传", en: "Please upload using multipart/form-data"},
	"server.err.missingFileField":       {zh: "缺少文件字段 file", en: `Missing "file" field`},
	"server.err.fileTooLarge":           {zh: "文件 {name} 超过 {max}MB 上限", en: "File {name} exceeds the {max}MB limit"},
	"server.err.fileNotFound":           {zh: "文件不存在", en: "File not found"},
	"server.err.adminOnly":              {zh: "仅管理员可操作", en: "Administrators only"},
	"server.err.noPresetSelected":       {zh: "请至少选择一个预设模板", en: "Please select at least one preset template"},
	"server.err.backupNotFound":         {zh: "备份不存在", en: "Backup not found"},
	"server.err.missingCred":            {zh: "缺少用户凭据", en: "Missing user credentials"},
	"server.err.invalidCred":            {zh: "凭据无效或已过期", en: "Credentials are invalid or expired"},
	"server.err.missingId":              {zh: "缺少 id", en: "Missing id"},

	// notify
	"server.week.0":              {zh: "周日", en: "Sun"},
	"server.week.1":              {zh: "周一", en: "Mon"},
	"server.week.2":              {zh: "周二", en: "Tue"},
	"server.week.3":              {zh: "周三", en: "Wed"},
	"server.week.4":              {zh: "周四", en: "Thu"},
	"server.week.5":              {zh: "周五", en: "Fri"},
	"server.week.6":              {zh: "周六", en: "Sat"},
	"server.notify.viewDetail":   {zh: "查看详情：点击查看审批详情", en: "View details: tap to open the approval"},
	"server.notify.applicant":    {zh: "- 申请人：{name}", en: "- Applicant: {name}"},
	"server.notify.type":         {zh: "- 类型：{value}", en: "- Type: {value}"},
	"server.notify.start":        {zh: "- 开始：{value}", en: "- Start: {value}"},
	"server.notify.end":          {zh: "- 结束：{value}", en: "- End: {value}"},
	"server.notify.reason":       {zh: "- 事由：{value}", en: "- Reason: {value}"},
	"server.notify.status":       {zh: "- 状态：{value}", en: "- Status: {value}"},
	"server.notify.handler":      {zh: "- 处理人：{name}", en: "- Handled by: {name}"},
	"server.notify.approved":     {zh: "已通过", en: "Approved"},
	"server.notify.rejected":     {zh: "已拒绝", en: "Rejected"},
	"server.notify.voidedStatus": {zh: "已作废", en: "Voided"},
	"server.notify.voidReason":   {zh: "- 作废原因：{value}", en: "- Void reason: {value}"},
	"server.notify.toReview":     {zh: "{applicant} 提交的「{defName}」待你审批", en: `"{defName}" from {applicant} awaits your approval`},
	"server.notify.cc":           {zh: "抄送你：{applicant} 提交的「{defName}」", en: `CC to you: "{defName}" from {applicant}`},
	"server.notify.ccApproved":   {zh: "抄送你：{applicant} 发起的「{defName}」已通过", en: `CC to you: "{defName}" from {applicant} has been approved`},
	"server.notify.resultApproved": {zh: "你发起的「{defName}」已通过", en: `Your "{defName}" has been approved`},
	"server.notify.resultRejected": {zh: "你发起的「{defName}」被拒绝", en: `Your "{defName}" was rejected`},
	"server.notify.resultVoided":   {zh: "你发起的「{defName}」已被管理员作废", en: `Your "{defName}" was voided by an administrator`},
	"server.notify.ccVoided":       {zh: "抄送你：{applicant} 发起的「{defName}」已被管理员作废", en: `CC to you: "{defName}" from {applicant} was voided by an administrator`},

	// export
	"server.export.adminOnly":         {zh: "仅管理员可导出审批数据", en: "Only administrators can export approval data"},
	"server.export.sheet":             {zh: "审批数据", en: "Approval Data"},
	"server.export.status.draft":      {zh: "草稿", en: "Draft"},
	"server.export.status.running":    {zh: "审批中", en: "In Review"},
	"server.export.status.approved":   {zh: "已通过", en: "Approved"},
	"server.export.status.rejected":   {zh: "已拒绝", en: "Rejected"},
	"server.export.status.withdrawn":  {zh: "已撤回", en: "Withdrawn"},
	"server.export.status.archived":   {zh: "已归档", en: "Archived"},
	"server.export.decision.approve":  {zh: "通过", en: "Approved"},
	"server.export.decision.reject":   {zh: "拒绝", en: "Rejected"},
	"server.export.decision.return":   {zh: "退回", en: "Returned"},
	"server.export.decision.withdraw": {zh: "撤回", en: "Withdrawn"},
	"server.export.decision.archive":  {zh: "归档", en: "Archived"},
	"server.export.dur.day":           {zh: "{n}天", en: "{n}d"},
	"server.export.dur.hour":          {zh: "{n}小时", en: "{n}h"},
	"server.export.dur.min":           {zh: "{n}分", en: "{n}m"},
	"server.export.h.id":              {zh: "单号", en: "No."},
	"server.export.h.title":           {zh: "标题", en: "Title"},
	"server.export.h.template":        {zh: "模板", en: "Template"},
	"server.export.h.category":        {zh: "分类", en: "Category"},
	"server.export.h.initiator":       {zh: "发起人", en: "Initiator"},
	"server.export.h.dept":            {zh: "发起部门", en: "Department"},
	"server.export.h.status":          {zh: "状态", en: "Status"},
	"server.export.h.createdAt":       {zh: "发起时间", en: "Submitted At"},
	"server.export.h.finishedAt":      {zh: "结束时间", en: "Finished At"},
	"server.export.h.duration":        {zh: "耗时", en: "Duration"},
	"server.export.h.lastHandler":     {zh: "末次处理", en: "Last Handler"},
	"server.export.h.lastComment":     {zh: "末次意见", en: "Last Comment"},
	"server.export.deptFallback":      {zh: "部门#{id}", en: "Dept #{id}"},
	"server.export.userFallback":      {zh: "用户#{id}", en: "User #{id}"},
	"server.export.tableRows":         {zh: "{n} 行", en: "{n} rows"},
	"server.export.decisionWrap":      {zh: "{name}（{decision}）", en: "{name} ({decision})"},

	// engine
	"engine.defMissing":           {zh: "流程定义 {id} 不存在", en: "Flow definition {id} not found"},
	"engine.defDisabled":          {zh: "该流程已停用，无法发起", en: "This flow is disabled and cannot be used"},
	"engine.instNotFound":         {zh: "审批单不存在", en: "Approval not found"},
	"engine.instFinished":         {zh: "审批单已结束，无法操作", en: "This approval has ended and cannot be modified"},
	"engine.badAction":            {zh: "不支持的动作: {action}", en: "Unsupported action: {action}"},
	"engine.archiveApprovedOnly":  {zh: "仅通过的审批单可归档", en: "Only approved requests can be archived"},
	"engine.resubmitReturnedOnly": {zh: "仅退回或已撤回的审批单可重新提交", en: "Only returned or withdrawn requests can be resubmitted"},
	"engine.defNotFound":          {zh: "流程定义不存在", en: "Flow definition not found"},
	"engine.noActiveTask":         {zh: "当前无待办任务", en: "No pending task"},
	"engine.withdrawOwnOnly":      {zh: "只能撤回本人发起的审批", en: "You can only withdraw approvals you started"},
	"engine.withdrawAtStart":      {zh: "开始位置无法撤回", en: "Cannot withdraw at the start"},
	"engine.withdrawFinished":     {zh: "已审批结束，无法撤回", en: "Already completed; cannot withdraw"},
	"engine.withdrawActed":        {zh: "已有人审批，无法撤回", en: "Someone has already approved; cannot withdraw"},
	"engine.transferNeedTarget":   {zh: "transfer 需要 transferTo", en: "transfer requires transferTo"},
	"engine.addsignNeedTarget":    {zh: "addsign 需要 addsignTo", en: "addsign requires addsignTo"},
	"engine.returnInvalidTarget":  {zh: "退回目标节点【{target}】无效或不在当前节点之前", en: `Return target node "{target}" is invalid or not before the current node`},
	"engine.notPending":           {zh: "您不是当前待审人或已处理过", en: "You are not a current approver or have already acted"},
	"engine.voidUnfinishedOnly":   {zh: "只能作废审批中或已通过的审批，请刷新后重试", en: "Only in-progress or approved requests can be voided. Refresh and try again."},
	"engine.voidReasonRequired":   {zh: "请填写作废原因，最多 1000 个字符", en: "A reason is required (maximum 1,000 characters)."},
	"engine.flow.invalid":         {zh: "流程结构无效", en: "Invalid flow structure"},
	"engine.flow.rootMustStart":   {zh: "流程根节点必须是发起人（start）", en: "The flow root must be the initiator (start)"},
	"engine.flow.noApprover":      {zh: "节点【{name}】未指定审批人", en: `Node "{name}" has no approver assigned`},
	"engine.flow.noNotifier":      {zh: "节点【{name}】未指定抄送人", en: `Node "{name}" has no CC recipient assigned`},
	"engine.flow.noRole":          {zh: "节点【{name}】未指定角色", en: `Node "{name}" has no role assigned`},
	"engine.flow.badLeaderLevel":  {zh: "节点【{name}】主管层级非法", en: `Node "{name}" has an invalid manager level`},
	"engine.flow.routeMinBranches": {zh: "条件分支至少需要两个分支", en: "A conditional branch needs at least two branches"},
	"engine.flow.routeNeedDefault": {zh: "条件分支需有一个默认（无条件）兜底分支", en: "A conditional branch needs one default (unconditional) fallback"},
	"engine.flow.needApprover":    {zh: "流程至少需要一个审批节点", en: "The flow needs at least one approval node"},
	"engine.flow.noMatchBranch":   {zh: "流程节点【{nodeId}】找不到符合条件的分支", en: `Flow node "{nodeId}" has no matching branch`},

	// form validation
	"form.err.required":        {zh: "请填写{label}", en: "Please fill in {label}"},
	"form.err.number":          {zh: "{label}必须是数字", en: "{label} must be a number"},
	"form.err.min":             {zh: "{label}不能小于 {min}", en: "{label} must be at least {min}"},
	"form.err.max":             {zh: "{label}不能大于 {max}", en: "{label} must be at most {max}"},
	"form.err.minLength":       {zh: "{label}至少 {n} 个字符", en: "{label} must be at least {n} characters"},
	"form.err.maxLength":       {zh: "{label}最多 {n} 个字符", en: "{label} must be at most {n} characters"},
	"form.err.pattern":         {zh: "{label}格式不正确", en: "{label} has an invalid format"},
	"form.err.minItems":        {zh: "{label}至少选择 {n} 项", en: "Select at least {n} for {label}"},
	"form.err.maxItems":        {zh: "{label}最多选择 {n} 项", en: "Select at most {n} for {label}"},
	"form.err.dateRangeOrder":  {zh: "{label}起始日期不能晚于结束日期", en: "{label}: start date cannot be later than end date"},
	"form.schema.notArray":     {zh: "表单结构必须是字段数组", en: "Form schema must be an array of fields"},
	"form.schema.invalidField": {zh: "字段定义无效", en: "Invalid field definition"},
	"form.schema.badKey":       {zh: "字段标识「{key}」非法（需字母/下划线开头）", en: `Invalid field key "{key}" (must start with a letter or underscore)`},
	"form.schema.dupKey":       {zh: "字段标识「{key}」重复", en: `Duplicate field key "{key}"`},
	"form.schema.badType":      {zh: "字段「{key}」类型非法", en: `Field "{key}" has an invalid type`},
	"form.schema.noLabel":      {zh: "字段「{key}」缺少标签", en: `Field "{key}" is missing a label`},
	"form.schema.noOptions":    {zh: "字段「{label}」需至少一个选项", en: `Field "{label}" needs at least one option`},
	"form.schema.nestedTable":  {zh: "明细子表不能再嵌套明细子表", en: "A sub-table cannot be nested inside another sub-table"},
	"form.schema.noColumns":    {zh: "明细子表「{label}」需至少一列", en: `Sub-table "{label}" needs at least one column`},
	"form.schema.badColType":   {zh: "明细子表列不支持 {type} 类型", en: "Sub-table columns do not support the {type} type"},

	// backup
	"backup.uploadTooLarge":   {zh: "备份文件不能超过 100MB", en: "Backup files must not exceed 100MB."},
	"backup.invalidFile":      {zh: "无效或不兼容的审批备份，请选择审批中心生成的 ZIP 或 DB 文件", en: "Invalid or incompatible approval backup. Select a ZIP or DB file created by Approval Center."},
	"backup.expandedTooLarge": {zh: "备份解压后不能超过 512MB 或 10000 个文件", en: "Expanded backups must not exceed 512MB or 10,000 files."},
	"backup.busy":             {zh: "另一项备份操作正在进行，请稍后重试", en: "Another backup operation is in progress. Try again later."},
	"backup.operationFailed":  {zh: "备份操作失败，请检查服务器日志后重试", en: "Backup operation failed. Check the server logs and try again."},
	"backup.rollbackFailed":   {zh: "还原失败且自动回滚未完成，请使用还原前生成的安全备份恢复，并检查服务器日志", en: "Restore failed and automatic rollback did not complete. Use the safety backup created before restoring and check the server logs."},
	"backup.restoreFailed":    {zh: "还原失败", en: "Restore failed"},

	// adminInst
	"adminInst.adminOnly":        {zh: "仅审批管理员可操作", en: "Approval administrators only"},
	"adminInst.voided":           {zh: "已作废", en: "Voided"},
	"adminInst.voidEvent":        {zh: "作废了审批", en: "Voided the approval"},
	"adminInst.deleteStatusOnly": {zh: "仅可删除已作废、已撤回或已驳回的审批单", en: "Only voided, withdrawn, or rejected approvals can be deleted"},
}
