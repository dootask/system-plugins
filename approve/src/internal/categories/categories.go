package categories

import (
	"strings"

	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
)

var builtinLabelMap = map[string]string{
	"attendance": "category.attendance",
	"admin":      "category.admin",
	"finance":    "category.finance",
	"hr":         "category.hr",
	"other":      "category.other",
}

var fineToGroup = map[string]string{
	"vacate":    "attendance",
	"overtime":  "attendance",
	"travel":    "attendance",
	"外出":        "attendance",
	"reimburse": "finance",
	"expense":   "finance",
	"review":    "other",
	"custom":    "other",
}

// DefaultCategories returns the 5 built-in template categories.
func DefaultCategories() []model.CategoryItem {
	return []model.CategoryItem{
		{Code: "attendance", Name: nil, SortOrder: 10},
		{Code: "admin", Name: nil, SortOrder: 20},
		{Code: "finance", Name: nil, SortOrder: 30},
		{Code: "hr", Name: nil, SortOrder: 40},
		{Code: "other", Name: nil, SortOrder: 50},
	}
}

// IsBuiltinCategoryCode reports whether code is one of the 5 built-in codes.
func IsBuiltinCategoryCode(code string) bool {
	_, ok := builtinLabelMap[code]
	return ok
}

// GroupLabelKey returns the i18n key for a built-in category code.
func GroupLabelKey(code string) string {
	if k, ok := builtinLabelMap[code]; ok {
		return k
	}
	return "category.other"
}

// GroupOf normalizes a template's category field to a valid group code.
func GroupOf(category string, knownCodes map[string]bool) string {
	if category == "" {
		return "other"
	}
	if knownCodes != nil {
		if knownCodes[category] {
			return category
		}
		if mapped, ok := fineToGroup[category]; ok && knownCodes[mapped] {
			return mapped
		}
		return "other"
	}
	if _, ok := builtinLabelMap[category]; ok {
		return category
	}
	if mapped, ok := fineToGroup[category]; ok {
		return mapped
	}
	return "other"
}

// DisplayName returns the display name of a category item.
func DisplayName(code string, name *string, t i18n.TFunc) string {
	if name != nil && strings.TrimSpace(*name) != "" {
		return strings.TrimSpace(*name)
	}
	if key, ok := builtinLabelMap[code]; ok {
		return t(key)
	}
	return code
}

// ResolveLabel resolves a template's raw category to its display label.
func ResolveLabel(rawCategory string, list []model.CategoryItem, t i18n.TFunc) string {
	if len(list) == 0 {
		list = DefaultCategories()
	}
	known := make(map[string]bool, len(list))
	for _, c := range list {
		known[c.Code] = true
	}
	groupCode := GroupOf(rawCategory, known)
	for _, c := range list {
		if c.Code == groupCode {
			return DisplayName(c.Code, c.Name, t)
		}
	}
	return t(GroupLabelKey(groupCode))
}
