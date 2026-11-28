/** 本机的当前用户：同事表里排在最前的那一个。网关列出同事表时把本地当前用户排在最前，两边靠这一条对上。登录接上以后换成登录的人。 */
import type { FaLibraryRows } from '../FaLibrary'

export const faMeId = (rows: FaLibraryRows): string | null => rows.profiles[0]?.id ?? null
