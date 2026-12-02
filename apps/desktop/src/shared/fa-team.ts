/** FA 团队管理：管理员在本机管理本团队的在职成员，不用跳管理端。 */
export type FaTeamRole = 'super_admin' | 'admin' | 'user'

/** 团队的一位成员。字段和 SaaS `GET /fa/team` 返回的一致（驼峰）。 */
export interface FaTeamMember {
  userId: string
  email: string | null
  chineseName: string
  englishName: string
  phone: string
  title: string
  joinedAt: string
  offboardedAt: string | null
  offboardReason: string
  rehireEligibility: string
  canViewContacts: boolean
  role: FaTeamRole | null
  /** 管理员设的初始密码还没改过。 */
  mustChangePassword: boolean
}

export interface FaTeamInviteInput {
  email: string
  password: string
  chineseName?: string
  englishName?: string
  phone?: string
  title?: string
  role?: FaTeamRole
}

export interface FaTeamProfilePatch {
  chineseName?: string
  englishName?: string
  phone?: string
  title?: string
  canViewContacts?: boolean
}

export interface FaTeamOffboardInput {
  reason?: string
  rehireEligibility?: string
}

export interface FaTeamApi {
  /** 本团队成员；离职的排在后面。 */
  members(): Promise<FaTeamMember[]>
  invite(input: FaTeamInviteInput): Promise<FaTeamMember>
  updateProfile(userId: string, patch: FaTeamProfilePatch): Promise<FaTeamMember>
  changeRole(userId: string, role: FaTeamRole): Promise<FaTeamMember>
  offboard(userId: string, input: FaTeamOffboardInput): Promise<FaTeamMember>
  reactivate(userId: string): Promise<FaTeamMember>
}