export function parsePagination(query = {}, { defaultLimit = 10, maxLimit = 50 } = {}) {
  const rawPage = Number(query.page);
  const rawLimit = Number(query.limit);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.floor(rawLimit), maxLimit) : defaultLimit;
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

export function buildPaginationMeta({ total, page, limit }) {
  const totalCount = Math.max(0, Number(total) || 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  return {
    total: totalCount,
    page,
    limit,
    pageSize: limit,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  };
}
