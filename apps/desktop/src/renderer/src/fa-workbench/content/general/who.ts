/** 本机的当前用户：同事表里最早的那一个，和网关的判法一致。登录接上以后换成登录的人。 */
import type { FaLibraryRows } from '../FaLibrary'

export const faMeId = (rows: FaLibraryRows): string | null => rows.profiles[0]?.id ?? null
