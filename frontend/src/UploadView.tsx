import { LogoutButton } from '@/components/logout-button';
import { BrandedPage, PAGE_BOX_CLASS, PAGE_BOX_SIZE_CLASS } from '@/components/BrandedPage';
import { FileUploadValidator } from './react_component/fileuploadvalidator';
import UserFileSelect from './react_component/userfileselect';

/**
 * The start page after signing in, in the login page's frame: one box with
 * a new project (upload) on the left and the user's projects on the right.
 * On phones the two stack in a box that fills the screen: a compact upload
 * strip on top, the project list below it scrolling inside the box.
 */
export function UploadView() {
  return (
    // LogoutButton renders nothing in local mode, where there is only the Guest.
    <BrandedPage headerRight={<LogoutButton />}>
      <div
        // view-transition-name: opening a project, this box opens up into the
        // tool's page card of the same name (see startPageTransition); the
        // sidebar's logo link shrinks the card back into it.
        data-slot="start-page"
        // Phones: a column as tall as the space between header and footer
        // (flex-1 from a height of 0, so the list's length can't make it
        // taller), so the list scrolls inside the box, not the page; at least
        // 22rem, below that the page scrolls.
        className={`${PAGE_BOX_CLASS} flex max-w-5xl flex-col [view-transition-name:totem-page] max-md:h-0 max-md:min-h-[22rem] max-md:flex-1 md:grid ${PAGE_BOX_SIZE_CLASS} md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]`}
      >
        <section className="min-h-0 min-w-0 shrink-0 overflow-y-auto border-b bg-muted/40 md:border-r md:border-b-0">
          <FileUploadValidator />
        </section>
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <UserFileSelect />
        </section>
      </div>
    </BrandedPage>
  );
}

export default UploadView;
