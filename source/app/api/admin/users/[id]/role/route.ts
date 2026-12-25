import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { requireSuperAdmin } from '@/lib/auth/require'
import { isLastActiveSuperAdmin, superAdminRemains } from '@/lib/auth/team-queries'
import { recordAdminAction } from '@/lib/auth/audit'
import { crossSiteRefusal } from '@/lib/security/request-origin'

const Body = z.object({ role: z.enum(['super_admin', 'admin']) })

/**
 * PATCH /api/admin/users/[id]/role
 *
 * Super-admin only. Changes another user's role. Refuses to demote the
 * only active super_admin (last-owner protection - GitHub pattern).
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = crossSiteRefusal(request)
  if (refused) return refused
  await requireSuperAdmin()

  const { id: targetUserId } = await params

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const parsed = Body.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'role must be super_admin or admin.' },
      { status: 400 },
    )
  }

  const newRole = parsed.data.role

  // If we're DEMOTING a super_admin to admin, verify they aren't the last one.
  if (newRole === 'admin') {
    let isLast: boolean
    try {
      isLast = await isLastActiveSuperAdmin(targetUserId)
    } catch {
      return NextResponse.json(
        { error: 'Could not check the other super-admins, so nothing was changed. Try again.' },
        { status: 500 },
      )
    }
    if (isLast) {
      return NextResponse.json(
        {
          error:
            'Cannot demote the only active super-admin. Promote someone else first.',
        },
        { status: 400 },
      )
    }
  }

  const svc = createServiceClient()

  // Read the user's current role BEFORE applying the change so the audit
  // payload can record both `from` and `to` values.
  const { data: existing, error: readError } = await svc
    .from('user_roles')
    .select('role')
    .eq('user_id', targetUserId)
    .maybeSingle()

  if (readError) {
    return NextResponse.json({ error: readError.message }, { status: 500 })
  }
  if (!existing) {
    return NextResponse.json({ error: 'User not found.' }, { status: 404 })
  }

  const previousRole = existing.role as string

  // Written only over the role just read, so two changes at once never mix.
  const { data: changed, error } = await svc
    .from('user_roles')
    .update({ role: newRole })
    .eq('user_id', targetUserId)
    .eq('role', previousRole)
    .select('user_id')

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  if (!changed?.length) {
    return NextResponse.json(
      { error: 'This role was changed at the same moment. Look at the team list and try again.' },
      { status: 409 },
    )
  }

  let undoFailure: string | null = null
  if (newRole === 'admin' && previousRole === 'super_admin' && !(await superAdminRemains())) {
    const { error: undoError } = await svc
      .from('user_roles')
      .update({ role: previousRole })
      .eq('user_id', targetUserId)
      .eq('role', newRole)
    if (!undoError) {
      return NextResponse.json(
        { error: 'Could not confirm another active super-admin, so the role was put back. Try again.' },
        { status: 500 },
      )
    }
    undoFailure = undoError.message
  }

  await recordAdminAction({
    action: 'user.role_change',
    resource_type: 'user',
    resource_id: targetUserId,
    payload: { from: previousRole, to: newRole },
  })

  if (undoFailure) {
    return NextResponse.json({ error: `The role could not be put back: ${undoFailure}` }, { status: 500 })
  }
  return NextResponse.json({ success: true, role: newRole })
}
