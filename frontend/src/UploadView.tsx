import { LogoutButton } from '@/components/logout-button';
import { BrandedPage, PAGE_BOX_CLASS } from '@/components/BrandedPage';
import { FileUploadValidator } from './react_component/fileuploadvalidator';
import UserFileSelect from './react_component/userfileselect';

/**
 * The start page after signing in, in the login page's frame: one box with
 * a new project (upload) on the left and the user's projects on the right.
 * On small screens the two stack, the new project first.
 */
export function UploadView() {
  return (
    // LogoutButton renders nothing in local mode, where there is only the Guest.
    <BrandedPage headerRight={<LogoutButton />}>
      <div
        // view-transition-name: opening a project, this box opens up into the
        // tool's page card of the same name (see startPageTransition).
        className={`${PAGE_BOX_CLASS} grid max-w-5xl [view-transition-name:totem-page] md:h-[min(640px,76dvh)] md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]`}
      >
        <section className="min-h-0 overflow-y-auto border-b bg-muted/40 md:border-r md:border-b-0">
          <FileUploadValidator />
        </section>
        <section className="flex min-h-0 flex-col max-md:max-h-[60dvh]">
          <UserFileSelect />
        </section>
      </div>
    </BrandedPage>
  );
}

export default UploadView;
