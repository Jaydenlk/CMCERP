// `POST /files`（上传，`FileInterceptor("file")`）—— G56 landing hero 图片
// 上传链路新增。admin-console 此前**零** `/files` BFF 代理（全仓 grep 核实，
// 见 `wt\landing-admin\DELIVERY-LANDING-ADMIN.md` "图片上传能力核实"节）——
// 不是重迁移某个既有 mock 路由，是给一个真实存在、此前从未接线的后端端点
// 补第一条薄代理。命名 1:1 照抄真实 `files.controller.ts` `@Controller("files")`
// 路径，同 `api/equipment/route.ts` <-> `equipment.controller.ts` 先例。
//
// 权限：真实端点 `@VisibilityScope("SELF")`——任意已登录成员可上传，细粒度
// 校验（大小/MIME/魔数）全在服务层，本层不重复判断。
//
// multipart 转发不能用 `fetchRealApi()`（该函数对存在 body 的请求硬编码补
// `Content-Type: application/json`，会破坏 multipart boundary），改用
// `fetchRealApiMultipart()`（见 `lib/real-session.ts` 头部注释）。浏览器发来
// 的 `FormData`（含 `File` 对象）可以直接作为 fetch body 再次转发，不需要
// 手动拼 multipart 字节。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApiMultipart, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function POST(request: NextRequest): Promise<NextResponse> {
  let incoming: FormData;
  try {
    incoming = await request.formData();
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "上传请求格式不对，重新选择文件再试" } },
      { status: 400 },
    );
  }

  const file = incoming.get("file");
  if (!(file instanceof Blob)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "没有收到文件，选一个再上传" } },
      { status: 400 },
    );
  }

  try {
    const response = await fetchRealApiMultipart("/files", incoming);
    const body = await forwardRealApiResponseBody(response);
    return NextResponse.json(body, { status: response.status });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}
